import { ApiReferenceReact } from '@scalar/api-reference-react';
import '@scalar/api-reference-react/style.css';
import { Button, Result, Spin } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/common';
import { LanguageSelector, useLang } from '../i18n';

// Same base as src/api/client.ts, but the docs fallback is the production
// backend (not localhost) so /docs still works if VITE_API_URL is unset.
const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '')
  || 'https://wapix-gateway.onrender.com';
const SPEC_URL = `${API_BASE}/openapi.json`;

// Brand purple (#5b00e6) via Scalar's CSS variables. --scalar-color-1 is
// Scalar's primary *text* colour, so it stays dark; the purple goes on the
// accent/button/background-accent variables instead.
const CUSTOM_CSS = `
  .light-mode {
    --scalar-color-accent: #5b00e6;
    --scalar-color-purple: #5b00e6;
    --scalar-button-1: #5b00e6;
    --scalar-button-1-hover: #4700b3;
    --scalar-button-1-color: #ffffff;
    --scalar-background-accent: #efe6ff;
    --scalar-font: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto,
      'Helvetica Neue', Arial, sans-serif;
  }
`;

type SpecState = 'loading' | 'ready' | 'error';

export default function DocsPage() {
  const { t } = useLang();
  const [state, setState] = useState<SpecState>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const previous = document.title;
    document.title = 'Wapix API Docs';
    return () => { document.title = previous; };
  }, []);

  // Preflight the spec so a missing/unreachable backend shows our localized
  // error instead of Scalar's own (English) empty state. Scalar then fetches
  // the same URL itself (browser-cached) for rendering + try-it.
  useEffect(() => {
    let cancelled = false;
    setState('loading');
    fetch(SPEC_URL)
      .then(async (res) => {
        if (!res.ok) throw new Error(`openapi.json ${res.status}`);
        const spec = await res.json().catch(() => null);
        if (!spec || typeof spec !== 'object' || !('openapi' in spec || 'swagger' in spec)) {
          throw new Error('openapi.json is not an OpenAPI document');
        }
        if (!cancelled) setState('ready');
      })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [attempt]);

  return (
    <div style={{ minHeight: '100dvh', background: '#fff' }}>
      <header
        className="wapix-landing-header"
        style={{
          background: '#fff', display: 'flex', alignItems: 'center', flexWrap: 'nowrap',
          justifyContent: 'space-between', padding: '8px clamp(16px, 5vw, 24px)', gap: 6,
          minHeight: 57, borderBottom: '1px solid #f0f0f0',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <Logo height={30} />
          <span className="wapix-docs-title" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{t('apiDocs')}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
          <LanguageSelector compact />
          <Link to="/">
            <Button type="text" size="large" style={{ minHeight: 44 }}>{t('backHome')}</Button>
          </Link>
        </div>
      </header>

      {state === 'loading' && (
        <div style={{ padding: 64, textAlign: 'center' }} role="status">
          <Spin size="large" />
          <p style={{ color: '#595959', marginTop: 16 }}>{t('docsLoading')}</p>
        </div>
      )}

      {state === 'error' && (
        <Result
          status="warning"
          title={t('docsError')}
          subTitle={t('docsErrorSub')}
          extra={(
            <Button type="primary" size="large" style={{ minHeight: 44 }}
              onClick={() => setAttempt((a) => a + 1)}>
              {t('retry')}
            </Button>
          )}
        />
      )}

      {state === 'ready' && (
        <ApiReferenceReact
          configuration={{
            url: SPEC_URL,
            title: 'Wapix API Docs',
            metaData: { title: 'Wapix API Docs' },
            layout: 'modern',
            // Light only, matching the rest of the site.
            forceDarkModeState: 'light',
            hideDarkModeToggle: true,
            customCss: CUSTOM_CSS,
            withDefaultFonts: false,
            showDeveloperTools: 'never',
            telemetry: false,
            // Try-it stays enabled (hideClientButton defaults to false).
            // No proxyUrl: requests go straight from the browser to the
            // WapiX backend (its CORS allows this origin), so the pasted
            // API key is never sent through Scalar's hosted proxy.
            persistAuth: false,
            authentication: {
              preferredSecurityScheme: 'ApiKeyAuth',
              securitySchemes: {
                ApiKeyAuth: { type: 'apiKey', name: 'x-api-key', in: 'header', value: '' },
              },
            },
          }}
        />
      )}
    </div>
  );
}
