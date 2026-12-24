import { GoogleGenAI } from '@google/genai';
import { supabase, supabaseAdmin } from '@/lib/supabase';

export type GeminiModelTier = 'in_app' | 'heavy' | 'flagship' | 'ocr';

export const AVAILABLE_GEMINI_MODELS = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Free Tier · Default)',
    tier: 'free',
    description: '1M context, strong multimodal & high-thinking reasoning, free on Gemini Developer API.',
  },
  {
    id: 'gemini-4-helium',
    label: 'Gemini 4 Helium (Free Tier · Backup)',
    tier: 'free',
    description: 'Fast Gemini 4 free-tier reasoning fallback when Hydrogen has demand spikes.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (Fast Bulk OCR)',
    tier: 'paid_or_fast',
    description: 'High-throughput slide extraction and lightweight parsing.',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon (Paid · Fast Frontier)',
    tier: 'paid',
    description: 'Frontier intelligence with fast end-to-end task completion.',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon (Paid · Max Accuracy)',
    tier: 'paid',
    description: 'Strongest flagship Gemini reasoning model for DSSG/ISGL clinical accuracy & auditing.',
  },
] as const;

export const DEFAULT_FREE_MODEL = 'gemini-4-hydrogen';
export const SECONDARY_FREE_MODEL = 'gemini-4-helium';
export const FALLBACK_FREE_MODEL = 'gemini-3.5-flash-lite';
export const FLAGSHIP_PAID_MODEL = 'gemini-4-carbon';
export const SECONDARY_PAID_MODEL = 'gemini-4-neon';
export const MULTIMODAL_EMBEDDING_MODEL = 'gemini-embedding-2';
export const EMBEDDING_DIMENSIONS = 768;

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey = '';

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    ''
  ).trim();
  if (!apiKey) return null;
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedApiKey = apiKey;
    cachedAiClient = new GoogleGenAI({ apiKey });
  }
  return cachedAiClient;
}

export interface ResolvedModelConfig {
  model: string;
  paidApiEnabled: boolean;
  useGoogleSearch: boolean;
}

/**
 * Resolves which Gemini model and grounding mode to use from school_study_profile,
 * safely defaulting to Free-Tier gemini-4-hydrogen when paid billing is not toggled on.
 */
export async function resolveGeminiModelConfig(
  tier: GeminiModelTier = 'in_app',
  overrideModel?: string
): Promise<ResolvedModelConfig> {
  let inAppModel = DEFAULT_FREE_MODEL;
  let heavyModel = DEFAULT_FREE_MODEL;
  let ocrModel = DEFAULT_FREE_MODEL;
  let paidApiEnabled = false;
  let useGoogleSearch = false;

  try {
    const sb = supabaseAdmin || supabase;
    if (sb) {
      const { data } = await sb
        .from('school_study_profile')
        .select('in_app_model, heavy_model, ocr_model, paid_api_enabled, use_google_search_grounding')
        .eq('id', 'default')
        .maybeSingle();

      if (data) {
        inAppModel = String(data.in_app_model || DEFAULT_FREE_MODEL);
        heavyModel = String(data.heavy_model || DEFAULT_FREE_MODEL);
        ocrModel = String(data.ocr_model || DEFAULT_FREE_MODEL);
        paidApiEnabled = Boolean(data.paid_api_enabled);
        useGoogleSearch = Boolean(data.use_google_search_grounding);
      }
    }
  } catch {
    // Table may not exist yet before migration runs — use safe defaults
  }

  let chosen =
    overrideModel ||
    (tier === 'flagship'
      ? paidApiEnabled
        ? FLAGSHIP_PAID_MODEL
        : DEFAULT_FREE_MODEL
      : tier === 'heavy'
      ? heavyModel
      : tier === 'ocr'
      ? ocrModel
      : inAppModel) ||
    DEFAULT_FREE_MODEL;

  // Never allow deprecated 1.5/2.0/2.5/argon model IDs
  if (/^gemini-(1\.5|2\.0|2\.5|4-argon)/i.test(chosen)) {
    chosen = paidApiEnabled && tier === 'flagship' ? FLAGSHIP_PAID_MODEL : DEFAULT_FREE_MODEL;
  }

  // If paid billing is off, force free-tier eligible model to avoid 429/billing failures
  const paidOnlyModels = new Set(['gemini-4-carbon', 'gemini-4-neon', 'gemini-3.1-pro-preview']);
  if (!paidApiEnabled && paidOnlyModels.has(chosen)) {
    chosen = DEFAULT_FREE_MODEL;
  }

  return {
    model: chosen,
    paidApiEnabled,
    useGoogleSearch: paidApiEnabled && useGoogleSearch,
  };
}

export interface GroundedSourceLink {
  title: string;
  url: string;
}

export interface GeminiInteractionResult {
  text: string;
  modelUsed: string;
  interactionId?: string;
  groundedSources: GroundedSourceLink[];
}

function extractGroundedSourcesFromResponse(raw: unknown): GroundedSourceLink[] {
  const sources: GroundedSourceLink[] = [];
  const seen = new Set<string>();

  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const url =
      (typeof obj.url === 'string' && obj.url) ||
      (typeof obj.uri === 'string' && obj.uri) ||
      '';
    const title =
      (typeof obj.title === 'string' && obj.title) ||
      (typeof obj.source === 'string' && obj.source) ||
      url;

    if (url && /^https?:\/\//i.test(url) && !seen.has(url)) {
      seen.add(url);
      sources.push({ title: String(title).slice(0, 140), url });
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val);
    }
  };

  walk(raw);
  return sources;
}

/**
 * Runs a Gemini Interactions API call (`client.interactions.create`) with automatic
 * graceful fallback to `gemini-4-hydrogen` if a paid-only model or search tool errors.
 */
export async function runGeminiInteraction(params: {
  tier?: GeminiModelTier;
  overrideModel?: string;
  systemInstruction?: string;
  input: string | Array<Record<string, unknown>>;
  enableGoogleSearch?: boolean;
  temperature?: number;
  thinkingLevel?: 'low' | 'medium' | 'high';
  jsonMode?: boolean;
  previousInteractionId?: string;
}): Promise<GeminiInteractionResult> {
  const client = getGeminiClient();
  if (!client) {
    throw new Error('GEMINI_API_KEY is not configured in environment variables.');
  }

  const cfg = await resolveGeminiModelConfig(params.tier || 'in_app', params.overrideModel);
  const modelsToTry = Array.from(
    new Set(
      params.tier === 'flagship'
        ? cfg.paidApiEnabled
          ? [cfg.model, FLAGSHIP_PAID_MODEL, SECONDARY_PAID_MODEL, DEFAULT_FREE_MODEL, SECONDARY_FREE_MODEL, FALLBACK_FREE_MODEL]
          : [cfg.model, DEFAULT_FREE_MODEL, SECONDARY_FREE_MODEL, 'gemini-3.8-flash', FALLBACK_FREE_MODEL]
        : [cfg.model, DEFAULT_FREE_MODEL, SECONDARY_FREE_MODEL, FALLBACK_FREE_MODEL]
    )
  );
  const shouldSearch = Boolean(params.enableGoogleSearch && cfg.useGoogleSearch);

  let lastError: unknown = null;

  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx += 1) {
    const model = modelsToTry[mIdx];
    const hasNextFallback = mIdx < modelsToTry.length - 1;
    try {
      const requestPayload: Record<string, unknown> = {
        model,
        input: params.input,
        store: Boolean(params.previousInteractionId),
      };

      if (params.systemInstruction) {
        requestPayload.system_instruction = params.systemInstruction;
      }
      if (params.previousInteractionId) {
        requestPayload.previous_interaction_id = params.previousInteractionId;
      }
      if (shouldSearch) {
        requestPayload.tools = [{ type: 'google_search' }];
      }
      const genCfg: Record<string, unknown> = {};
      if (typeof params.temperature === 'number') {
        genCfg.temperature = params.temperature;
      }
      if (params.thinkingLevel && /^gemini-4-/i.test(model)) {
        genCfg.thinking_level = params.thinkingLevel;
      }
      if (Object.keys(genCfg).length > 0) {
        requestPayload.generation_config = genCfg;
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const callPromise = (client.interactions.create as any)(requestPayload);
      // Guard against slow 503 demand-spike hangs when another healthy fallback model is queued next
      const timeoutMs = hasNextFallback
        ? params.tier === 'flagship'
          ? 24000
          : params.tier === 'heavy'
          ? 18000
          : 10000
        : 55000;
      const response = await Promise.race([
        callPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${model} timed out after ${timeoutMs}ms`)), timeoutMs)
        ),
      ]);

      // Extract output text from modern Interactions API response shape
      let text = '';
      if (typeof response?.output_text === 'string' && response.output_text) {
        text = response.output_text;
      } else if (Array.isArray(response?.outputs)) {
        text = response.outputs
          .filter((o: Record<string, unknown>) => o && (o.type === 'text' || typeof o.text === 'string'))
          .map((o: Record<string, unknown>) => String(o.text || ''))
          .join('\n')
          .trim();
      }

      if (!text) {
        throw new Error(`Empty response from ${model}`);
      }

      return {
        text: params.jsonMode ? stripMarkdownJsonFences(text) : text,
        modelUsed: model,
        interactionId: typeof response?.id === 'string' ? response.id : undefined,
        groundedSources: extractGroundedSourcesFromResponse(response),
      };
    } catch (err) {
      lastError = err;
      // Retry with fallback model without google_search if paid tool failed
      if (shouldSearch && model === cfg.model) {
        try {
          const fallbackPayload: Record<string, unknown> = {
            model: DEFAULT_FREE_MODEL,
            input: params.input,
            store: false,
          };
          if (params.systemInstruction) {
            fallbackPayload.system_instruction = params.systemInstruction;
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const res2 = await (client.interactions.create as any)(fallbackPayload);
          const text2 =
            typeof res2?.output_text === 'string' && res2.output_text
              ? res2.output_text
              : Array.isArray(res2?.outputs)
              ? res2.outputs
                  .map((o: Record<string, unknown>) => String(o?.text || ''))
                  .filter(Boolean)
                  .join('\n')
                  .trim()
              : '';
          if (text2) {
            return {
              text: params.jsonMode ? stripMarkdownJsonFences(text2) : text2,
              modelUsed: DEFAULT_FREE_MODEL,
              groundedSources: [],
            };
          }
        } catch {
          // continue loop
        }
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Gemini interaction failed');
}

export function stripMarkdownJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (match && match[1]) return match[1].trim();
  return trimmed;
}

export function parseGeminiJson<T>(raw: string): T {
  const cleaned = stripMarkdownJsonFences(raw);
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Attempt to locate outermost JSON object or array
    const firstObj = cleaned.indexOf('{');
    const firstArr = cleaned.indexOf('[');
    const start =
      firstObj === -1
        ? firstArr
        : firstArr === -1
        ? firstObj
        : Math.min(firstObj, firstArr);
    const end =
      start === firstArr ? cleaned.lastIndexOf(']') : cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as T;
    }
    throw new Error('Could not parse structured JSON from Gemini output');
  }
}

/**
 * Generates a 768-dim multimodal vector embedding using Free-Tier `gemini-embedding-2`.
 * Accepts text AND optional base64 JPEG image so slide diagrams/ECGs/histology share one vector space!
 */
export async function embedMultimodalContent(params: {
  text?: string;
  imageBase64?: string;
  imageMimeType?: string;
}): Promise<number[] | null> {
  const client = getGeminiClient();
  if (!client) return null;

  const parts: Array<Record<string, unknown>> = [];
  if (params.text && params.text.trim()) {
    parts.push({ text: params.text.trim().slice(0, 12000) });
  }
  if (params.imageBase64 && params.imageBase64.trim()) {
    const cleanB64 = params.imageBase64.replace(/^data:[^;]+;base64,/, '');
    parts.push({
      inlineData: {
        mimeType: params.imageMimeType || 'image/jpeg',
        data: cleanB64,
      },
    });
  }
  if (parts.length === 0) return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await (client.models.embedContent as any)({
      model: MULTIMODAL_EMBEDDING_MODEL,
      contents: [{ parts }],
      config: {
        outputDimensionality: EMBEDDING_DIMENSIONS,
      },
    });
    const values = response?.embeddings?.[0]?.values || response?.embedding?.values;
    if (Array.isArray(values) && values.length === EMBEDDING_DIMENSIONS) {
      return values.map(Number);
    }
    return null;
  } catch (err) {
    console.warn('gemini-embedding-2 error (falling back to text-only keyword search):', err);
    return null;
  }
}

export function isMissingSchoolEngineTableError(err: unknown): boolean {
  const msg = String(
    err instanceof Error
      ? err.message
      : (err as { message?: string; code?: string })?.message ||
          (err as { code?: string })?.code ||
          ''
  );
  return (
    /does not exist|relation .* does not exist|schema cache|42P01|PGRST205|Could not find the table/i.test(
      msg
    )
  );
}
