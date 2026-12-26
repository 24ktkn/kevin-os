import { NextRequest, NextResponse } from 'next/server';
import { Environment, GoogleGenAI } from '@google/genai';
import {
  DEFAULT_FREE_MODEL,
  FALLBACK_FREE_MODEL,
  SECONDARY_FREE_MODEL,
  parseGeminiJson,
  resolveGeminiModelConfig,
  runGeminiInteraction,
} from '@/lib/gemini-client';

export const dynamic = 'force-dynamic';
export const maxDuration = 45;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonCors(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: CORS_HEADERS });
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export interface TaggedElement {
  id: number;
  tag: string;
  role?: string;
  text: string;
  href?: string;
  type?: string;
  placeholder?: string;
  x: number; // viewport CSS px center
  y: number;
  w: number;
  h: number;
}

export interface CoPilotStepHistoryItem {
  step: number;
  intent: string;
  actionSummary: string;
  result?: string;
  steeringNote?: string;
}

export interface CoPilotPlannedAction {
  type:
    | 'click_element'
    | 'click_xy'
    | 'type'
    | 'key'
    | 'scroll'
    | 'navigate'
    | 'open_tab'
    | 'go_back'
    | 'download_url'
    | 'wait';
  elementId?: number;
  x?: number; // 0..1000 normalized OR CSS px when from native computerUse
  y?: number;
  normalized?: boolean;
  text?: string;
  pressEnter?: boolean;
  clearFirst?: boolean;
  key?: string;
  deltaY?: number;
  url?: string;
  ms?: number;
}

export interface CoPilotStepDecision {
  status: 'action' | 'confirm' | 'need_human' | 'done';
  intent: string;
  thought?: string;
  requiresApproval?: boolean;
  approvalReason?: string;
  actions: CoPilotPlannedAction[];
  summary?: string;
  extractedLinks?: Array<{ label: string; url: string; price?: string; coupon?: string; notes?: string }>;
  modelUsed?: string;
  engine?: 'native_computer_use' | 'som_vision';
}

function getApiKey(): string {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    ''
  ).trim();
}

/**
 * Maps Google's native `gemini-2.5-computer-use-preview-10-2025` function calls
 * (which use 0..1000 normalized coordinates) into our unified CoPilotPlannedAction array.
 */
function mapNativeComputerUseCalls(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  calls: Array<{ name?: string; args?: Record<string, any> }>
): { actions: CoPilotPlannedAction[]; requiresApproval: boolean; approvalReason: string; intent: string } {
  const actions: CoPilotPlannedAction[] = [];
  let requiresApproval = false;
  let approvalReason = '';
  const intents: string[] = [];

  for (const call of calls) {
    const name = String(call.name || '').toLowerCase();
    const args = call.args || {};
    if (args.safety_decision?.decision === 'require_confirmation') {
      requiresApproval = true;
      approvalReason = String(args.safety_decision.explanation || 'Sensitive action requires your approval.');
    }

    if (name === 'click_at' || name === 'hover_at') {
      actions.push({
        type: 'click_xy',
        x: Number(args.x ?? 500),
        y: Number(args.y ?? 500),
        normalized: true,
      });
      intents.push(`Click at (${Math.round(Number(args.x ?? 500))}, ${Math.round(Number(args.y ?? 500))})`);
    } else if (name === 'type_text_at') {
      actions.push({
        type: 'click_xy',
        x: Number(args.x ?? 500),
        y: Number(args.y ?? 500),
        normalized: true,
      });
      actions.push({
        type: 'type',
        text: String(args.text || ''),
        pressEnter: args.press_enter !== false,
        clearFirst: args.clear_before_typing !== false,
      });
      intents.push(`Type "${String(args.text || '').slice(0, 40)}"`);
    } else if (name === 'navigate') {
      actions.push({ type: 'navigate', url: String(args.url || '') });
      intents.push(`Navigate to ${String(args.url || '')}`);
    } else if (name === 'go_back') {
      actions.push({ type: 'go_back' });
      intents.push('Go back');
    } else if (name === 'scroll_document' || name === 'scroll_at') {
      const dir = String(args.direction || 'down').toLowerCase();
      const mag = Number(args.magnitude || 600);
      actions.push({ type: 'scroll', deltaY: dir === 'up' ? -mag : mag });
      intents.push(`Scroll ${dir}`);
    } else if (name === 'key_combination') {
      actions.push({ type: 'key', key: String(args.keys || 'Enter') });
      intents.push(`Press ${String(args.keys || 'Enter')}`);
    } else if (name === 'wait_5_seconds') {
      actions.push({ type: 'wait', ms: 2500 });
      intents.push('Wait for page load');
    }
  }

  return {
    actions,
    requiresApproval,
    approvalReason,
    intent: intents.join(' → ') || 'Performing browser action',
  };
}

/**
 * POST /api/ai/computer-use
 * Powers Kevin's Vivaldi Live Steerable Co-Pilot Extension:
 * - mode: 'step' -> Visual Observe-Think-Act step (Set-of-Marks + Live Screenshot + Mid-Flight User Steering)
 * - mode: 'shopping_research' -> Fast Canadian deal, price & coupon research pass before live verification
 */
export async function POST(req: NextRequest) {
  try {
    const apiKey = getApiKey();
    if (!apiKey) {
      return jsonCors(
        { success: false, error: 'GEMINI_API_KEY is not configured on the server.' },
        500
      );
    }

    const body = (await req.json().catch(() => ({}))) as {
      mode?: 'step' | 'shopping_research';
      // Shopping research params
      query?: string;
      region?: string;
      // Step params
      goal?: string;
      preset?: 'general' | 'elentra' | 'shopping' | 'download';
      url?: string;
      pageTitle?: string;
      viewport?: { width: number; height: number };
      screenshotBase64?: string;
      screenshotMimeType?: string;
      elements?: TaggedElement[];
      history?: CoPilotStepHistoryItem[];
      steeringNotes?: string[];
      downloadedFiles?: string[];
      targetFolderLabel?: string;
      preferNativeComputerUse?: boolean;
    };

    const mode = body.mode || 'step';

    // =========================================================================
    // MODE 1: FAST DEAL & COUPON RESEARCH PASS (Canadian Retailers + Coupons)
    // =========================================================================
    if (mode === 'shopping_research') {
      const query = String(body.query || '').trim();
      if (!query) {
        return jsonCors({ success: false, error: 'Shopping item query is required.' }, 400);
      }

      const prompt = `You are Kevin's Canadian Deal & Coupon Hunter (London, Ontario, Canada — CAD pricing, Canadian shipping).
Item requested: "${query}"

Provide a concise, actionable shopping game plan for our live Vivaldi Co-Pilot browser to check right now.
Return ONLY valid JSON (no markdown fences):
{
  "summary": "2-sentence quick buying tip (what specs/variants to watch out for and typical good CAD price)",
  "retailers": [
    {
      "name": "Store Name (e.g. Amazon.ca, Best Buy Canada, Canada Computers, Costco.ca, RedFlagDeals, Manufacturer CA)",
      "searchUrl": "Direct working https:// search URL on that Canadian retailer for this item",
      "whyCheck": "Short reason (e.g. lowest price history, open-box deals, price-match, student discount)"
    }
  ],
  "couponIdeas": [
    { "code": "CODE or Strategy", "where": "Store / checkout / Rakuten / RedFlagDeals", "note": "What it gives or how to verify" }
  ],
  "checklist": ["3 short things to verify in-browser (e.g. seller is shipped by Amazon.ca, check coupon checkbox, compare final CAD + shipping)"]
}
Include 4 to 5 top Canadian retailer direct search URLs (always real https:// URLs with URL-encoded query terms).`;

      const res = await runGeminiInteraction({
        tier: 'in_app',
        input: prompt,
        enableGoogleSearch: true,
        temperature: 0.2,
        jsonMode: true,
      });

      const parsed = parseGeminiJson<{
        summary?: string;
        retailers?: Array<{ name: string; searchUrl: string; whyCheck: string }>;
        couponIdeas?: Array<{ code: string; where: string; note: string }>;
        checklist?: string[];
      }>(res.text);

      return jsonCors({
        success: true,
        modelUsed: res.modelUsed,
        groundedSources: res.groundedSources,
        research: {
          summary: parsed?.summary || 'Ready to compare top Canadian retailers live in Vivaldi.',
          retailers: Array.isArray(parsed?.retailers) ? parsed.retailers.slice(0, 6) : [],
          couponIdeas: Array.isArray(parsed?.couponIdeas) ? parsed.couponIdeas.slice(0, 6) : [],
          checklist: Array.isArray(parsed?.checklist) ? parsed.checklist.slice(0, 5) : [],
        },
      });
    }

    // =========================================================================
    // MODE 2: LIVE STEERABLE VISUAL CO-PILOT STEP (Set-of-Marks + Computer Use)
    // =========================================================================
    const goal = String(body.goal || '').trim();
    if (!goal) {
      return jsonCors({ success: false, error: 'A task goal is required.' }, 400);
    }

    const screenshotBase64 = String(body.screenshotBase64 || '').replace(/^data:image\/[^;]+;base64,/, '');
    const screenshotMimeType = body.screenshotMimeType || 'image/jpeg';
    const currentUrl = String(body.url || '');
    const pageTitle = String(body.pageTitle || '');
    const viewport = body.viewport || { width: 1280, height: 800 };
    const elements = Array.isArray(body.elements) ? body.elements.slice(0, 120) : [];
    const history = Array.isArray(body.history) ? body.history.slice(-10) : [];
    const steeringNotes = Array.isArray(body.steeringNotes)
      ? body.steeringNotes.map((s) => String(s || '').trim()).filter(Boolean)
      : [];
    const downloadedFiles = Array.isArray(body.downloadedFiles) ? body.downloadedFiles : [];

    // 2A. Optional Native Gemini Computer Use API path when paid billing is enabled
    const modelCfg = await resolveGeminiModelConfig('in_app');
    if ((modelCfg.paidApiEnabled || body.preferNativeComputerUse) && screenshotBase64) {
      try {
        const aiBeta = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
        const nativePrompt = [
          `Goal: ${goal}`,
          `Current URL: ${currentUrl} (${pageTitle})`,
          steeringNotes.length > 0
            ? `URGENT LIVE USER CORRECTIONS (OBEY IMMEDIATELY):\n${steeringNotes.map((s) => `- ${s}`).join('\n')}`
            : '',
          history.length > 0
            ? `Recent steps:\n${history.map((h) => `Step ${h.step}: ${h.intent} (${h.actionSummary})`).join('\n')}`
            : '',
          'Never solve CAPTCHAs or submit payment without confirmation. Return a single concise next browser action, or explain clearly when done.',
        ]
          .filter(Boolean)
          .join('\n\n');

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const nativeRes: any = await aiBeta.models.generateContent({
          model: 'gemini-2.5-computer-use-preview-10-2025',
          contents: [
            {
              role: 'user',
              parts: [
                { text: nativePrompt },
                { inlineData: { mimeType: screenshotMimeType, data: screenshotBase64 } },
              ],
            },
          ],
          config: {
            tools: [{ computerUse: { environment: Environment.ENVIRONMENT_BROWSER } }],
          },
        });

        const calls = Array.isArray(nativeRes?.functionCalls) ? nativeRes.functionCalls : [];
        if (calls.length > 0) {
          const mapped = mapNativeComputerUseCalls(calls);
          const decision: CoPilotStepDecision = {
            status: mapped.requiresApproval ? 'confirm' : 'action',
            intent: mapped.intent,
            requiresApproval: mapped.requiresApproval,
            approvalReason: mapped.approvalReason || undefined,
            actions: mapped.actions,
            modelUsed: 'gemini-2.5-computer-use-preview-10-2025',
            engine: 'native_computer_use',
          };
          return jsonCors({ success: true, decision });
        }
        if (nativeRes?.text) {
          return jsonCors({
            success: true,
            decision: {
              status: 'done',
              intent: 'Task complete',
              summary: String(nativeRes.text).trim(),
              actions: [],
              modelUsed: 'gemini-2.5-computer-use-preview-10-2025',
              engine: 'native_computer_use',
            } satisfies CoPilotStepDecision,
          });
        }
      } catch {
        // Gracefully fall through to Set-of-Marks Vision engine (works on free tier!)
      }
    }

    // 2B. Primary Free-Tier & High-Precision Set-of-Marks (SoM) Vision Engine!
    // Uses the live screenshot with numbered cyan badges [1..N] + interactive element map so clicks hit pixel-center!
    const compactElementList = elements
      .map((el) => {
        const bits = [
          `[${el.id}] <${el.tag}${el.type ? ` type=${el.type}` : ''}${el.role ? ` role=${el.role}` : ''}>`,
          el.text ? `"${el.text.slice(0, 75)}"` : el.placeholder ? `placeholder="${el.placeholder.slice(0, 50)}"` : '',
          el.href ? `href=${el.href.slice(0, 110)}` : '',
          `(${Math.round(el.x)},${Math.round(el.y)})`,
        ].filter(Boolean);
        return bits.join(' ');
      })
      .join('\n');

    const presetHint =
      body.preset === 'elentra'
        ? 'PRESET: Schulich Elentra / Rise 360 / Panopto File Collector. Look carefully for "Slides", "Lecture", "Resources", "Handout", "DSSG", "ISGL", and direct .pdf/.pptx/.docx links. Avoid downloading optional readings unless asked. Use `download_url` for direct file links or `click_element` on download buttons.'
        : body.preset === 'shopping'
        ? 'PRESET: Canadian Shopping, Best Price & Coupon Hunter (CAD). Compare real in-stock CAD prices, shipping, seller ratings, and coupon checkboxes/codes. NEVER submit payment/checkout — pause with status="confirm" right before checkout or set status="done" with a clean comparison table in `extractedLinks`!'
        : body.preset === 'download'
        ? `PRESET: Collect & File Downloads (target folder: ${body.targetFolderLabel || 'selected folder'}). Locate and download the requested files cleanly.`
        : 'PRESET: Open-Ended General Live Browser Co-Pilot & AI Assistant. You can act on literally ANY website open in Vivaldi (YouTube, Reddit, Google, articles, docs, shopping, anything) OR answer conversational questions about what is currently on screen. If Kevin asks a question or summary about the visible page, answer directly with status="done" and a helpful summary (or scroll first if more content is needed). If Kevin asks you to click a video, scroll posts, open a thread, search, navigate, or interact with the page, execute the exact live browser action cleanly.';

    const systemInstruction = `You are Kevin's Live Steerable Vivaldi Browser Co-Pilot (powered by Gemini Vision + Set-of-Marks).
You see the live screenshot of Kevin's active Vivaldi browser tab, where interactive elements are labeled with numbered cyan badges [1], [2], [3]... matching the ELEMENT MAP below.

CRITICAL RULES:
1. LIVE USER STEERING TAKES TOP PRIORITY: If there are LIVE USER CORRECTIONS below, immediately adapt your plan to obey Kevin's correction!
2. PREFER \`click_element\` with the exact numbered \`elementId\` from the screenshot/element map whenever the target has a badge (it hits exact pixel center). Only use \`click_xy\` (0..1000 normalized) if clicking inside an untagged canvas/iframe/image.
3. NEVER solve CAPTCHAs, Cloudflare "verify you are human" checks, 2FA/Duo prompts, or enter passwords/credit cards! If you see a login wall, Duo 2FA, or CAPTCHA, IMMEDIATELY return \`status: "need_human"\` explaining what Kevin should complete before clicking Resume.
4. SAFETY GATE: Before ANY payment/checkout submission, order placement, sending an email/message, posting publicly, or deleting data, return \`status: "confirm"\`, \`requiresApproval: true\`, and clearly state \`approvalReason\`.
5. Take 1 (or at most 2 tightly coupled, e.g., click search box + type with pressEnter) crisp actions per step so Kevin can watch, steer, or interrupt live!
6. When a direct downloadable PDF/PPTX/DOCX URL is clearly visible in \`href\`, you may use \`{"type":"download_url","url":"..."}\` or click its badge.
7. IMPORTANT: Whenever \`actions\` is non-empty (such as clicking a button or calling \`download_url\`), set \`status: "action"\` (or \`"confirm"\` if sensitive). ONLY return \`status: "done"\` with \`actions: []\` AFTER the requested clicks/downloads have already happened on a prior step (or when all prices/info are already visible and no more actions are needed).

Respond ONLY with valid JSON (no markdown fences):
{
  "status": "action" | "confirm" | "need_human" | "done",
  "intent": "Short 4-10 word description of what you are doing right now",
  "thought": "1 concise sentence explaining why",
  "requiresApproval": false,
  "approvalReason": "",
  "actions": [
    { "type": "click_element", "elementId": 12 }
    // Allowed action types:
    // { "type": "click_element", "elementId": number }
    // { "type": "click_xy", "x": 0..1000, "y": 0..1000, "normalized": true }
    // { "type": "type", "elementId": number (optional), "text": "...", "pressEnter": true|false, "clearFirst": true|false }
    // { "type": "key", "key": "Enter"|"Escape"|"Tab"|"PageDown"|"PageUp" }
    // { "type": "scroll", "deltaY": 600 | -600 }
    // { "type": "navigate", "url": "https://..." }
    // { "type": "open_tab", "url": "https://..." }
    // { "type": "go_back" }
    // { "type": "download_url", "url": "https://..." }
    // { "type": "wait", "ms": 1500 }
  ],
  "summary": "Final answer / comparison / downloaded files recap when status is done",
  "extractedLinks": [
    { "label": "Item or Store", "url": "https://...", "price": "$199 CAD", "coupon": "SAVE10", "notes": "In stock, free shipping" }
  ]
}`;

    const userText = [
      `GOAL: ${goal}`,
      presetHint,
      `CURRENT TAB: ${currentUrl || '(blank)'} | Title: ${pageTitle || '(untitled)'} | Viewport: ${viewport.width}x${viewport.height}`,
      downloadedFiles.length > 0
        ? `FILES ALREADY DOWNLOADED THIS RUN: ${downloadedFiles.join(', ')}`
        : '',
      steeringNotes.length > 0
        ? `🔥 LIVE USER CORRECTIONS (HIGHEST PRIORITY — APPLY NOW):\n${steeringNotes.map((s) => `- ${s}`).join('\n')}`
        : '',
      history.length > 0
        ? `RECENT STEPS:\n${history
            .map(
              (h) =>
                `- Step ${h.step}: ${h.intent} [${h.actionSummary}]${h.result ? ` → ${h.result}` : ''}${
                  h.steeringNote ? ` (User steered: ${h.steeringNote})` : ''
                }`
            )
            .join('\n')}`
        : 'RECENT STEPS: (first step)',
      compactElementList
        ? `VISIBLE INTERACTIVE ELEMENT MAP (matches numbered cyan badges on screenshot):\n${compactElementList}`
        : 'VISIBLE INTERACTIVE ELEMENT MAP: (none detected — use navigate, scroll, or normalized click_xy)',
    ]
      .filter(Boolean)
      .join('\n\n');

    const aiBeta = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
    // Cascade cleanly across all 4 free-tier-proven vision models so a per-model 429 or 503 never halts a run!
    const visionModels = Array.from(
      new Set([
        FALLBACK_FREE_MODEL, // gemini-3.5-flash-lite (fast low-latency vision)
        'gemini-3.8-flash',
        SECONDARY_FREE_MODEL, // gemini-4-helium
        DEFAULT_FREE_MODEL, // gemini-4-hydrogen
      ])
    );

    let rawText = '';
    let usedModel = '';
    let lastErr: unknown = null;
    let sawQuotaError = false;

    for (const model of visionModels) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const parts: any[] = [{ text: userText }];
        if (screenshotBase64) {
          parts.push({ inlineData: { mimeType: screenshotMimeType, data: screenshotBase64 } });
        }
        const resp = await aiBeta.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config: {
            systemInstruction,
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        });
        if (resp?.text) {
          rawText = resp.text;
          usedModel = model;
          break;
        }
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (/429|quota|resource_exhausted|rate.?limit/i.test(msg)) {
          sawQuotaError = true;
        }
      }
    }

    if (!rawText) {
      if (sawQuotaError) {
        return jsonCors(
          {
            success: false,
            quotaExceeded: true,
            error:
              'Google AI Studio free-tier rate limit reached across all vision models. Wait ~60s before AI Vision steps — or for Schulich Elentra/Panopto modules, use the ⚡ 1-Click Schulich Grabber (uses 0 AI quota!).',
          },
          429
        );
      }
      return jsonCors(
        {
          success: false,
          error:
            lastErr instanceof Error
              ? `Gemini vision step failed: ${lastErr.message}`
              : 'All Gemini vision models failed for this step.',
        },
        502
      );
    }

    const parsed = parseGeminiJson<Partial<CoPilotStepDecision>>(rawText);
    const actions = Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 3) : [];
    let status: CoPilotStepDecision['status'] =
      parsed?.status === 'done' ||
      parsed?.status === 'confirm' ||
      parsed?.status === 'need_human' ||
      parsed?.status === 'action'
        ? parsed.status
        : actions.length > 0
        ? 'action'
        : 'done';

    // Never silently drop actions if the model paired status="done" with a download_url or click!
    if (status === 'done' && actions.length > 0) {
      status = 'action';
    }

    const decision: CoPilotStepDecision = {
      status,
      intent: String(parsed?.intent || (status === 'done' ? 'Task complete' : 'Next browser step')),
      thought: parsed?.thought ? String(parsed.thought) : undefined,
      requiresApproval: Boolean(parsed?.requiresApproval || status === 'confirm'),
      approvalReason: parsed?.approvalReason ? String(parsed.approvalReason) : undefined,
      actions,
      summary: parsed?.summary ? String(parsed.summary) : undefined,
      extractedLinks: Array.isArray(parsed?.extractedLinks) ? parsed.extractedLinks : undefined,
      modelUsed: usedModel,
      engine: 'som_vision',
    };

    return jsonCors({ success: true, decision });
  } catch (err: unknown) {
    return jsonCors(
      { success: false, error: err instanceof Error ? err.message : 'Computer Use API failed' },
      500
    );
  }
}
