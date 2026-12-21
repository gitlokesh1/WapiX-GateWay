import { App } from 'antd';
import {
  useMemo, useRef, useState, type KeyboardEvent, type ReactNode,
} from 'react';
import { useLang } from '../i18n';

type CodeTab = 'curl' | 'node' | 'python';

const API_BASE = (
  (import.meta.env.VITE_API_URL as string | undefined)?.trim().replace(/\/$/, '')
  || 'https://wapix-gateway.onrender.com'
);
const ENDPOINT = `${API_BASE}/api/send-message`;

const CODE: Record<CodeTab, string> = {
  curl: `curl -X POST ${ENDPOINT} \\
  -H "x-api-key: YOUR_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{
    "to": "919999999999",
    "text": "Your order is shipped!",
    "recipientOptIn": true
  }'`,
  node: `const response = await fetch("${ENDPOINT}", {
  method: "POST",
  headers: {
    "x-api-key": "YOUR_API_KEY",
    "content-type": "application/json",
  },
  body: JSON.stringify({
    to: "919999999999",
    text: "Your order is shipped!",
    recipientOptIn: true,
  }),
});

const data = await response.json();
console.log(data);`,
  python: `import requests

response = requests.post(
    "${ENDPOINT}",
    headers={
        "x-api-key": "YOUR_API_KEY",
        "content-type": "application/json",
    },
    json={
        "to": "919999999999",
        "text": "Your order is shipped!",
        "recipientOptIn": True,
    },
)

print(response.json())`,
};

const RESPONSE_JSON = `{
  "ok": true,
  "messageId": "msg_123456789",
  "status": "queued",
  "sessionId": "ses_123456789"
}`;

const TABS: { id: CodeTab; label: string }[] = [
  { id: 'curl', label: 'cURL' },
  { id: 'node', label: 'Node.js' },
  { id: 'python', label: 'Python' },
];

function TabIcon({ tab }: { tab: CodeTab }) {
  if (tab === 'curl') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="m5 7 5 5-5 5M12.5 17H19" fill="none" stroke="currentColor"
          strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tab === 'node') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M12 2.8 20 7.4v9.2L12 21.2 4 16.6V7.4Z" fill="rgba(104, 194, 74, 0.14)"
          stroke="#68c24a" strokeWidth="1.8" strokeLinejoin="round" />
        <text x="12" y="15.2" textAnchor="middle" fontSize="7" fontWeight="800"
          fill="#8ee06f" fontFamily="Arial, sans-serif">JS</text>
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M11.8 3.2c-2.8 0-4.3 1.2-4.3 3.4v3h4.7v1.2H6.1c-1.7 0-2.9 1.6-2.9 4s1.2 4 2.9 4h1.4v-3.1c0-2 1.5-3.4 3.5-3.4h3.7c1.6 0 2.8-1.2 2.8-2.9V6.6c0-2.2-1.5-3.4-4.3-3.4Z"
        fill="#4b9fd8" />
      <path d="M12.2 20.8c2.8 0 4.3-1.2 4.3-3.4v-3h-4.7v-1.2h6.1c1.7 0 2.9-1.6 2.9-4s-1.2-4-2.9-4h-1.4v3.1c0 2-1.5 3.4-3.5 3.4H9.3c-1.6 0-2.8 1.2-2.8 2.9v2.8c0 2.2 1.5 3.4 4.3 3.4Z"
        fill="#f5c542" opacity="0.95" />
      <circle cx="10" cy="6.3" r="1" fill="#fff" />
      <circle cx="14" cy="17.7" r="1" fill="#17324a" />
    </svg>
  );
}

const KEYWORDS = new Set([
  'await', 'const', 'curl', 'false', 'False', 'import', 'print', 'true', 'True',
]);

function highlightLine(line: string, lineIndex: number): ReactNode {
  const pattern = /(https?:\/\/[^\s"']+)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(-[A-Za-z]+)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$-]*)|(\s+)|(.)/g;
  const nodes: ReactNode[] = [];
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(line)) !== null) {
    const [text, url, quoted, flag, number, word] = match;
    const rest = line.slice(pattern.lastIndex);
    let className = 'wapix-code-punct';

    if (url) className = 'wapix-code-url';
    else if (quoted) className = /^\s*:/.test(rest) ? 'wapix-code-key' : 'wapix-code-string';
    else if (flag) className = 'wapix-code-flag';
    else if (number) className = 'wapix-code-number';
    else if (word) {
      if (word === 'true' || word === 'True' || word === 'false' || word === 'False') {
        className = 'wapix-code-boolean';
      } else if (KEYWORDS.has(word)) className = 'wapix-code-keyword';
      else if (/^\s*:/.test(rest) || /^\s*=/.test(rest)) className = 'wapix-code-key';
      else if (/^\s*\(/.test(rest) || /^\s*\./.test(rest)) className = 'wapix-code-function';
      else className = 'wapix-code-name';
    } else if (/^\s+$/.test(text)) className = '';

    nodes.push(className
      ? <span key={`${lineIndex}-${key++}`} className={className}>{text}</span>
      : text);
  }

  return nodes.length ? nodes : '\u00a0';
}

function HighlightedCode({ code }: { code: string }) {
  return (
    <>
      {code.split('\n').map((line, index) => (
        <span className="wapix-code-line" key={index}>
          <span className="wapix-code-line-number" aria-hidden="true">{index + 1}</span>
          <span className="wapix-code-line-text">{highlightLine(line, index)}</span>
        </span>
      ))}
    </>
  );
}

export default function CodeWindow() {
  const { message } = App.useApp();
  const { t } = useLang();
  const [activeTab, setActiveTab] = useState<CodeTab>('curl');
  const [responseOpen, setResponseOpen] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const codeRef = useRef<HTMLElement | null>(null);
  const code = useMemo(() => CODE[activeTab], [activeTab]);

  const selectTab = (index: number, focus = false) => {
    const next = TABS[(index + TABS.length) % TABS.length];
    setActiveTab(next.id);
    if (focus) tabRefs.current[(index + TABS.length) % TABS.length]?.focus();
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      selectTab(index + 1, true);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      selectTab(index - 1, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectTab(0, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectTab(TABS.length - 1, true);
    }
  };

  const copyCode = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(code);
      message.success(t('codeCopied'));
      return;
    } catch {
      // Fall through to the legacy selection-based copy below.
    }

    const textarea = document.createElement('textarea');
    textarea.value = code;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    textarea.remove();

    if (copied) {
      message.success(t('codeCopied'));
      return;
    }

    if (codeRef.current) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(codeRef.current);
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    message.error(t('errCopy'));
  };

  return (
    <div className="wapix-code-window">
      <div className="wapix-code-titlebar">
        <span className="wapix-code-dots" aria-hidden="true">
          <span className="wapix-code-dot wapix-code-dot-red" />
          <span className="wapix-code-dot wapix-code-dot-yellow" />
          <span className="wapix-code-dot wapix-code-dot-green" />
        </span>
        <span className="wapix-code-post-badge">POST</span>
      </div>

      <div className="wapix-code-toolbar">
        <div className="wapix-code-tabs" role="tablist" aria-label={t('apiCodeExample')}>
          {TABS.map((tab, index) => (
            <button
              key={tab.id}
              ref={(node) => { tabRefs.current[index] = node; }}
              id={`wapix-code-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              aria-controls="wapix-code-panel"
              tabIndex={activeTab === tab.id ? 0 : -1}
              className={`wapix-code-tab${activeTab === tab.id ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <TabIcon tab={tab.id} />
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="wapix-code-copy"
          onClick={copyCode}
          aria-label={t('copyCodeExample')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <rect x="8" y="8" width="11" height="11" rx="2" fill="none"
              stroke="currentColor" strokeWidth="1.8" />
            <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"
              fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <span>{t('codeCopy')}</span>
        </button>
      </div>

      <div className="wapix-code-endpoint" aria-label={`POST ${ENDPOINT}`}>
        <span className="wapix-code-endpoint-method">[POST]</span>
        <span>{ENDPOINT}</span>
      </div>

      <div
        id="wapix-code-panel"
        className="wapix-code-scroll"
        role="tabpanel"
        aria-labelledby={`wapix-code-tab-${activeTab}`}
      >
        <pre className="wapix-code-pre">
          <code ref={codeRef}>
            <HighlightedCode code={code} />
          </code>
        </pre>
      </div>

      <div className="wapix-code-footer">
        <span className="wapix-code-response-status">
          <span className="wapix-code-status-dot" aria-hidden="true" />
          {t('codeResponse')}: 202 Accepted
        </span>
        <button
          type="button"
          className="wapix-code-response-toggle"
          aria-expanded={responseOpen}
          aria-controls="wapix-code-response"
          onClick={() => setResponseOpen((open) => !open)}
        >
          <span>{responseOpen ? t('hideResponse') : t('seeResponse')}</span>
          <span
            className={`wapix-code-chevron${responseOpen ? ' is-open' : ''}`}
            aria-hidden="true"
          />
        </button>
      </div>

      {responseOpen && (
        <div id="wapix-code-response" className="wapix-code-response">
          <pre className="wapix-code-pre">
            <code>
              <HighlightedCode code={RESPONSE_JSON} />
            </code>
          </pre>
        </div>
      )}
    </div>
  );
}
