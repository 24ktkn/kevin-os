import { NextRequest, NextResponse } from 'next/server';
import { google } from 'googleapis';
import {
  GDOCS_OAUTH_SCOPES,
  getGoogleDocsAndDriveClients,
  saveGoogleDocsRefreshToken,
} from '@/lib/google-docs-school';

export const dynamic = 'force-dynamic';

const OAUTH_PLAYGROUND_REDIRECT = 'https://developers.google.com/oauthplayground';

export async function GET() {
  const { drive, connected, clientId, error } = await getGoogleDocsAndDriveClients();

  const authUrl = clientId
    ? `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
        clientId
      )}&redirect_uri=${encodeURIComponent(
        OAUTH_PLAYGROUND_REDIRECT
      )}&response_type=code&scope=${encodeURIComponent(
        GDOCS_OAUTH_SCOPES
      )}&access_type=offline&prompt=consent`
    : '';

  if (!connected || !drive) {
    return NextResponse.json({
      connected: false,
      authUrl,
      error: error || 'Google Docs & Drive not connected yet.',
    });
  }

  try {
    const about = await drive.about.get({ fields: 'user(emailAddress,displayName)' });
    return NextResponse.json({
      connected: true,
      email: about.data.user?.emailAddress || '',
      displayName: about.data.user?.displayName || '',
      authUrl,
    });
  } catch (err: unknown) {
    return NextResponse.json({
      connected: false,
      authUrl,
      error: err instanceof Error ? err.message : 'Google Docs token expired — reconnect.',
    });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      tokenOrCode?: string;
      refreshToken?: string;
    };
    const rawInput = String(body.tokenOrCode || body.refreshToken || '').trim();
    if (!rawInput) {
      return NextResponse.json(
        { success: false, error: 'Paste the Google authorization redirect URL, code, or refresh token.' },
        { status: 400 }
      );
    }

    const { clientId, clientSecret } = await getGoogleDocsAndDriveClients();
    if (!clientId || !clientSecret) {
      return NextResponse.json(
        { success: false, error: 'Google OAuth Client ID/Secret not configured on server.' },
        { status: 500 }
      );
    }

    const oauth2 = new google.auth.OAuth2(clientId, clientSecret, OAUTH_PLAYGROUND_REDIRECT);
    let token = rawInput.replace(/^["']|["']$/g, '').trim();

    if (token.includes('code=')) {
      try {
        const u = new URL(token);
        const c = u.searchParams.get('code');
        if (c) token = c;
      } catch {
        const m = token.match(/[?&]code=([^&]+)/);
        if (m?.[1]) token = decodeURIComponent(m[1]);
      }
    }

    if (token.startsWith('4/') || !token.startsWith('1//')) {
      const { tokens } = await oauth2.getToken(token);
      if (tokens.refresh_token) {
        token = tokens.refresh_token;
      } else {
        return NextResponse.json(
          {
            success: false,
            error: 'Google did not return a refresh token. Make sure you clicked Approve using the fresh link.',
          },
          { status: 400 }
        );
      }
    }

    await saveGoogleDocsRefreshToken(token);

    // Verify connection works
    const check = await getGoogleDocsAndDriveClients();
    if (!check.drive) {
      return NextResponse.json({ success: false, error: 'Saved token could not initialize Drive.' }, { status: 500 });
    }
    const about = await check.drive.about.get({ fields: 'user(emailAddress)' });

    return NextResponse.json({
      success: true,
      connected: true,
      email: about.data.user?.emailAddress || '',
      message: `Connected Google Docs & Drive (${about.data.user?.emailAddress || '24ktkn@gmail.com'})!`,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : 'Failed to connect Google Docs & Drive.',
      },
      { status: 500 }
    );
  }
}
