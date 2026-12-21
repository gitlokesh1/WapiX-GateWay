import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Logo } from '../components/common';
import { LanguageSelector, useLang } from '../i18n';

const { Title, Paragraph } = Typography;

// 16px input text stops iOS Safari auto-zooming on focus; large size gives
// a 40px field height instead of the cramped 32px default.
const INPUT_STYLE = { fontSize: 16 } as const;
const SUBMIT_STYLE = { minHeight: 48, fontSize: 16, marginTop: 4 } as const;
// Bigger tap target for the login/register switch link under the form.
const SWITCH_LINK_STYLE = {
  display: 'inline-block', padding: '10px 6px', margin: '-10px -6px',
} as const;

function AuthShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{
      // dvh tracks the visible area as mobile browser chrome shows/hides.
      minHeight: '100dvh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 'clamp(16px, 4vw, 24px)',
      background: 'linear-gradient(180deg, #f3efff 0%, #ffffff 100%)',
    }}>
      <Card style={{ width: '100%', maxWidth: 420 }}
        styles={{ body: { padding: '28px clamp(20px, 6vw, 32px)' } }}>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
          <LanguageSelector compact />
        </div>
        <div style={{ textAlign: 'center', marginBottom: 8 }}><Logo height={44} /></div>
        <Title level={3} style={{
          textAlign: 'center', marginTop: 0, marginBottom: 24,
          fontSize: 'clamp(22px, 6vw, 24px)', lineHeight: 1.25,
        }}>{title}</Title>
        {children}
      </Card>
    </div>
  );
}

export function LoginPage() {
  const { t } = useLang();
  const { login, user, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [expired] = useState(() => sessionStorage.getItem('wapix_expired') === '1');
  if (!loading && user) {
    return <Navigate to={user.role === 'admin' ? '/admin' : '/app'} replace />;
  }

  return (
    <AuthShell title={t('welcomeBack')}>
      {expired && !error && <Alert type="warning" showIcon
        message={t('sessionExpired')}
        style={{ marginBottom: 16 }} />}
      {error && <Alert type="error" message={error} showIcon
        style={{ marginBottom: 16, overflowWrap: 'anywhere' }} />}
      <Form layout="vertical" onFinish={async (values) => {
        if (busy) return;
        setBusy(true); setError(null);
        try {
          const user = await login(values.email.trim(), values.password);
          sessionStorage.removeItem('wapix_expired');
          const from = (location.state as any)?.from ?? sessionStorage.getItem('wapix_from');
          sessionStorage.removeItem('wapix_from');
          const fallback = user.role === 'admin' ? '/admin' : '/app';
          navigate(typeof from === 'string' && from.startsWith('/')
            && !from.startsWith('//') && !from.startsWith('/login') && from !== '/'
            ? from : fallback);
        } catch (err: any) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Form.Item name="email" label={t('email')}
          rules={[{ required: true, type: 'email', message: t('validEmail') }]}>
          <Input size="large" style={INPUT_STYLE} inputMode="email"
            autoComplete="email" autoCapitalize="none" spellCheck={false}
            placeholder="you@business.com" />
        </Form.Item>
        <Form.Item name="password" label={t('password')} rules={[{ required: true, message: t('enterPassword') }]}>
          <Input.Password size="large" style={INPUT_STYLE}
            autoComplete="current-password" maxLength={128} placeholder={t('yourPassword')} />
        </Form.Item>
        <Button type="primary" htmlType="submit" block size="large"
          style={SUBMIT_STYLE} loading={busy}>{t('login')}</Button>
      </Form>
      <Paragraph style={{ textAlign: 'center', marginTop: 16, marginBottom: 0 }}>
        {t('newToWapix')}{' '}
        <Link to="/register" style={SWITCH_LINK_STYLE}>{t('createFreeAccount')}</Link>
      </Paragraph>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { t } = useLang();
  const { register, user, loading } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!loading && user) {
    return <Navigate to={user.role === 'admin' ? '/admin' : '/app'} replace />;
  }

  return (
    <AuthShell title={t('createFreeAccount')}>
      {error && <Alert type="error" message={error} showIcon
        style={{ marginBottom: 16, overflowWrap: 'anywhere' }} />}
      <Form layout="vertical" onFinish={async (values) => {
        if (busy) return;
        setBusy(true); setError(null);
        try {
          const user = await register(values.email.trim(), values.password, values.businessName.trim());
          sessionStorage.removeItem('wapix_expired');
          sessionStorage.removeItem('wapix_from');
          navigate(user.role === 'admin' ? '/admin' : '/app/connect');
        } catch (err: any) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Form.Item name="businessName" label={t('businessName')}
          rules={[{ required: true, whitespace: true, message: t('enterBusiness') }]}>
          <Input size="large" style={INPUT_STYLE} autoComplete="organization" maxLength={120}
            placeholder={t('businessPlaceholder')} />
        </Form.Item>
        <Form.Item name="email" label={t('email')}
          rules={[{ required: true, type: 'email', message: t('validEmail') }]}>
          <Input size="large" style={INPUT_STYLE} inputMode="email"
            autoComplete="email" autoCapitalize="none" spellCheck={false}
            placeholder="you@business.com" />
        </Form.Item>
        <Form.Item name="password" label={t('password')}
          rules={[{ required: true, min: 8, message: t('atLeast8') }]}>
          <Input.Password size="large" style={INPUT_STYLE}
            autoComplete="new-password" maxLength={128} placeholder={t('atLeast8')} />
        </Form.Item>
        <Button type="primary" htmlType="submit" block size="large"
          style={SUBMIT_STYLE} loading={busy}>{t('createAccount')}</Button>
      </Form>
      <Paragraph style={{ textAlign: 'center', marginTop: 14, marginBottom: 0, color: '#595959' }}>
        {t('agreePrefix')}{' '}
        <Link to="/terms" style={SWITCH_LINK_STYLE}>{t('termsTitle')}</Link>{' '}
        {t('agreeAnd')}{' '}
        <Link to="/privacy" style={SWITCH_LINK_STYLE}>{t('privacyTitle')}</Link>
        {t('agreeSuffix')}
      </Paragraph>
      <Paragraph style={{ textAlign: 'center', marginTop: 16, marginBottom: 0 }}>
        {t('alreadyAccount')}{' '}
        <Link to="/login" style={SWITCH_LINK_STYLE}>{t('login')}</Link>
      </Paragraph>
    </AuthShell>
  );
}
