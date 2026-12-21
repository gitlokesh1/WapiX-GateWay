import { ConfigProvider, Result, Button, Spin } from 'antd';
import enUS from 'antd/locale/en_US';
import zhCN from 'antd/locale/zh_CN';
import { LanguageProvider, useLang } from './i18n';
import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext';
import { ProtectedRoute } from './components/common';
import { AdminLayout, DashboardLayout } from './components/layouts';
// Route-level code splitting: landing visitors don't download dashboard/admin code.
const LandingPage = lazy(() => import('./pages/LandingPage'));
const LoginPage = lazy(() => import('./pages/AuthPages').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('./pages/AuthPages').then((m) => ({ default: m.RegisterPage })));
const dash = () => import('./pages/dashboard/DashboardPages');
const OverviewPage = lazy(() => dash().then((m) => ({ default: m.OverviewPage })));
const ConnectPage = lazy(() => dash().then((m) => ({ default: m.ConnectPage })));
const ApiKeysPage = lazy(() => dash().then((m) => ({ default: m.ApiKeysPage })));
const SendMessagePage = lazy(() => dash().then((m) => ({ default: m.SendMessagePage })));
const MessagesPage = lazy(() => dash().then((m) => ({ default: m.MessagesPage })));
const WebhookPage = lazy(() => dash().then((m) => ({ default: m.WebhookPage })));
const PlansPage = lazy(() => dash().then((m) => ({ default: m.PlansPage })));
const adm = () => import('./pages/admin/AdminPages');
const AdminOverviewPage = lazy(() => adm().then((m) => ({ default: m.AdminOverviewPage })));
const AdminCustomersPage = lazy(() => adm().then((m) => ({ default: m.AdminCustomersPage })));
const AdminMiddlewarePage = lazy(() => adm().then((m) => ({ default: m.AdminMiddlewarePage })));
const AdminCustomerHealthPage = lazy(() => adm().then((m) => ({ default: m.AdminCustomerHealthPage })));
import './index.css';

function NotFound({ to = '/', labelKey = 'goHome' }: { to?: string; labelKey?: string }) {
  const { t } = useLang();
  return (
    <Result status="404" title={t('pageNotFound')}
      subTitle={t('pageMoved')}
      extra={<Button type="primary"><Link to={to}>{t(labelKey)}</Link></Button>} />
  );
}

function App() {
  const { lang } = useLang();
  return (
    <ConfigProvider locale={lang === 'zh' ? zhCN : enUS}
      theme={{
        token: {
          colorPrimary: '#5b00e6',
          colorLink: '#5b00e6',
          colorWarning: '#f5a800',
          // AntD defaults (0.45 / 0.25 alpha) fail WCAG AA contrast for
          // small secondary text and placeholders on white.
          colorTextSecondary: 'rgba(0, 0, 0, 0.65)',
          colorTextDescription: 'rgba(0, 0, 0, 0.65)',
          colorTextPlaceholder: 'rgba(0, 0, 0, 0.55)',
          controlHeight: 36,
          borderRadius: 8,
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
        },
        components: {
          Button: { primaryShadow: 'none' },
          // No siderBg override: it forced the dark admin sider white,
          // leaving only the menu strip dark. Light sider stays white
          // via AntD's lightSiderBg default.
          Layout: { headerBg: '#ffffff' },
        },
      }}
    >
      <BrowserRouter>
        <AuthProvider>
          <Suspense fallback={<div style={{ padding: 64, textAlign: 'center' }}><Spin size="large" /></div>}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />

            <Route path="/app" element={<ProtectedRoute><DashboardLayout /></ProtectedRoute>}>
              <Route index element={<OverviewPage />} />
              <Route path="connect" element={<ConnectPage />} />
              <Route path="api-keys" element={<ApiKeysPage />} />
              <Route path="send" element={<SendMessagePage />} />
              <Route path="messages" element={<MessagesPage />} />
              <Route path="webhook" element={<WebhookPage />} />
              <Route path="plans" element={<PlansPage />} />
              <Route path="*" element={<NotFound to="/app" labelKey="goDashboard" />} />
            </Route>

            <Route path="/admin" element={<ProtectedRoute><AdminLayout /></ProtectedRoute>}>
              <Route index element={<AdminOverviewPage />} />
              <Route path="customers" element={<AdminCustomersPage />} />
              <Route path="middleware" element={<AdminMiddlewarePage />} />
              <Route path="customer-health" element={<AdminCustomerHealthPage />} />
              <Route path="*" element={<NotFound to="/admin" labelKey="goAdmin" />} />
            </Route>

            <Route path="*" element={<NotFound />} />
          </Routes>
          </Suspense>
        </AuthProvider>
      </BrowserRouter>
    </ConfigProvider>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LanguageProvider>
      <App />
    </LanguageProvider>
  </React.StrictMode>,
);
