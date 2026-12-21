import { App as AntApp, ConfigProvider, Result, Button, Spin } from 'antd';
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
// Scalar is heavy (~1.1 MB gzip) — it must stay in this lazy chunk only,
// never in the main/landing bundle.
const DocsPage = lazy(() => import('./pages/DocsPage'));
const TermsPage = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.TermsPage })));
const PrivacyPage = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.PrivacyPage })));
const RefundPage = lazy(() => import('./pages/LegalPages').then((m) => ({ default: m.RefundPage })));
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
      extra={<Link to={to}><Button type="primary" style={{ minHeight: 44 }}>{t(labelKey)}</Button></Link>} />
  );
}

function App() {
  const { lang } = useLang();
  return (
    <ConfigProvider locale={lang === 'zh' ? zhCN : enUS}
      theme={{
        token: {
          // Brand purple everywhere — no AntD default blue (#1677ff)
          // surfaces. Selected/active = light lavender + purple, like
          // the active sidebar item the user liked.
          colorPrimary: '#5b00e6',
          colorPrimaryHover: '#7a1ff2',
          colorPrimaryActive: '#4700b3',
          colorPrimaryBg: '#efe6ff',
          colorPrimaryBgHover: '#e2d1ff',
          colorPrimaryBorder: '#c9a8ff',
          colorPrimaryBorderHover: '#a870ff',
          colorInfo: '#5b00e6',
          colorInfoBg: '#f3efff',
          colorInfoBorder: '#d9c2ff',
          colorLink: '#5b00e6',
          colorLinkHover: '#7a1ff2',
          colorLinkActive: '#4700b3',
          controlItemBgActive: '#efe6ff',
          controlItemBgActiveHover: '#e2d1ff',
          controlItemBgHover: '#f6f0ff',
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
          Button: { primaryShadow: 'none', defaultHoverColor: '#5b00e6', defaultHoverBorderColor: '#a870ff', defaultActiveColor: '#4700b3', defaultActiveBorderColor: '#5b00e6' },
          Menu: {
            itemSelectedBg: '#efe6ff', itemSelectedColor: '#5b00e6',
            itemHoverBg: '#f6f0ff', itemHoverColor: '#5b00e6', itemActiveBg: '#e2d1ff',
            darkItemBg: '#1d0538', darkSubMenuItemBg: '#1d0538',
            darkItemSelectedBg: '#5b00e6', darkItemSelectedColor: '#ffffff',
            darkItemHoverBg: 'rgba(122, 31, 242, 0.35)', darkItemHoverColor: '#ffffff',
          },
          Tabs: { inkBarColor: '#5b00e6', itemSelectedColor: '#5b00e6', itemHoverColor: '#7a1ff2', itemActiveColor: '#4700b3' },
          Switch: { colorPrimary: '#5b00e6', colorPrimaryHover: '#7a1ff2' },
          Checkbox: { colorPrimary: '#5b00e6', colorPrimaryHover: '#7a1ff2' },
          Radio: { colorPrimary: '#5b00e6', colorPrimaryHover: '#7a1ff2', buttonSolidCheckedBg: '#5b00e6', buttonSolidCheckedHoverBg: '#7a1ff2', buttonSolidCheckedActiveBg: '#4700b3' },
          Pagination: { itemActiveBg: '#efe6ff', itemLinkBg: '#ffffff' },
          Slider: { trackBg: '#5b00e6', trackHoverBg: '#7a1ff2', handleColor: '#5b00e6', handleActiveColor: '#4700b3', dotActiveBorderColor: '#5b00e6' },
          Progress: { defaultColor: '#5b00e6' },
          Select: { optionSelectedBg: '#efe6ff', optionSelectedColor: '#4700b3', optionActiveBg: '#f6f0ff', activeBorderColor: '#5b00e6', hoverBorderColor: '#a870ff', activeOutlineColor: 'rgba(91, 0, 230, 0.15)' },
          Dropdown: { controlItemBgActive: '#efe6ff', controlItemBgActiveHover: '#e2d1ff', controlItemBgHover: '#f6f0ff' },
          Input: { activeBorderColor: '#5b00e6', hoverBorderColor: '#a870ff', activeShadow: '0 0 0 2px rgba(91, 0, 230, 0.15)' },
          InputNumber: { activeBorderColor: '#5b00e6', hoverBorderColor: '#a870ff', activeShadow: '0 0 0 2px rgba(91, 0, 230, 0.15)', handleHoverColor: '#5b00e6' },
          DatePicker: { activeBorderColor: '#5b00e6', hoverBorderColor: '#a870ff', activeShadow: '0 0 0 2px rgba(91, 0, 230, 0.15)', cellActiveWithRangeBg: '#efe6ff', cellHoverWithRangeBg: '#f6f0ff' },
          Alert: { colorInfoBg: '#f3efff', colorInfoBorder: '#d9c2ff' },
          Spin: { colorPrimary: '#5b00e6' },
          Segmented: { itemSelectedBg: '#efe6ff', itemSelectedColor: '#5b00e6', itemHoverBg: '#f6f0ff', trackBg: '#f3efff' },
          Steps: { colorPrimary: '#5b00e6' },
          Tree: { nodeSelectedBg: '#efe6ff', nodeHoverBg: '#f6f0ff' },
          Table: { rowSelectedBg: '#efe6ff', rowSelectedHoverBg: '#e2d1ff', rowHoverBg: '#faf7ff' },
          // No siderBg override: it forced the dark admin sider white,
          // leaving only the menu strip dark. Light sider stays white
          // via AntD's lightSiderBg default.
          Layout: { headerBg: '#ffffff' },
        },
      }}
    >
      <AntApp component={false}>
      <BrowserRouter>
        <AuthProvider>
          <Suspense fallback={<div style={{ padding: 64, textAlign: 'center' }}><Spin size="large" /></div>}>
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/docs" element={<DocsPage />} />
            <Route path="/terms" element={<TermsPage />} />
            <Route path="/privacy" element={<PrivacyPage />} />
            <Route path="/refund" element={<RefundPage />} />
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
      </AntApp>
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
