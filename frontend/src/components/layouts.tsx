import {
  ApiOutlined, ControlOutlined, DashboardOutlined, EllipsisOutlined, HeartOutlined, KeyOutlined, LogoutOutlined, MenuOutlined,
  MessageOutlined, QrcodeOutlined, SendOutlined, SettingOutlined, ShopOutlined,
  TeamOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Dropdown, Layout, Menu, Result, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Logo } from './common';
import { LanguageSelector, useLang } from '../i18n';

const { Header, Sider, Content } = Layout;

function Shell({ admin, children }: { admin?: boolean; children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { t } = useLang();
  const location = useLocation();
  const navigate = useNavigate();
  // Below the `lg` breakpoint the sider is a hidden overlay drawer; the
  // header hamburger (a real, labelled button) opens it. Previously the
  // only control was AntD's unlabelled zero-width trigger floating over
  // the page title, invisible on the dark admin shell.
  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 992,
  );
  const [collapsed, setCollapsed] = useState(isMobile);

  // Navigating closes the mobile drawer; Escape does too.
  useEffect(() => { if (isMobile) setCollapsed(true); }, [location.pathname, isMobile]);
  useEffect(() => {
    if (!isMobile || collapsed) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setCollapsed(true); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isMobile, collapsed]);

  const customerItems = [
    { key: '/app', icon: <DashboardOutlined />, label: <Link to="/app">{t('overview')}</Link> },
    { key: '/app/connect', icon: <QrcodeOutlined />, label: <Link to="/app/connect">{t('connectWhatsApp')}</Link> },
    { key: '/app/api-keys', icon: <KeyOutlined />, label: <Link to="/app/api-keys">{t('apiKeys')}</Link> },
    { key: '/app/send', icon: <SendOutlined />, label: <Link to="/app/send">{t('sendMessage')}</Link> },
    { key: '/app/messages', icon: <MessageOutlined />, label: <Link to="/app/messages">{t('messages')}</Link> },
    { key: '/app/webhook', icon: <ApiOutlined />, label: <Link to="/app/webhook">{t('webhook')}</Link> },
    { key: '/app/plans', icon: <ShopOutlined />, label: <Link to="/app/plans">{t('plans')}</Link> },
    ...(user?.role === 'admin'
      ? [{ key: '/admin', icon: <SettingOutlined />, label: <Link to="/admin">WapiX Admin</Link> }]
      : []),
  ];
  const adminItems = [
    { key: '/admin', icon: <DashboardOutlined />, label: <Link to="/admin">{t('overview')}</Link> },
    { key: '/admin/customers', icon: <TeamOutlined />, label: <Link to="/admin/customers">{t('customers')}</Link> },
    { key: '/admin/middleware', icon: <ControlOutlined />, label: <Link to="/admin/middleware">{t('middlewareControl')}</Link> },
    { key: '/app', icon: <ThunderboltOutlined />, label: <Link to="/app">{t('customerDashboard')}</Link> },
  ];
  const items = admin ? adminItems : customerItems;
  const selected = items
    .map((i) => i.key)
    .filter((k) => location.pathname === k || location.pathname.startsWith(`${k}/`))
    .sort((a, b) => b.length - a.length)[0] ?? items[0].key;

  return (
    <Layout style={{ minHeight: '100dvh' }}>
      {isMobile && !collapsed && (
        <div className="wapix-sider-backdrop" aria-hidden="true"
          onClick={() => setCollapsed(true)} />
      )}
      <Sider
        className="wapix-sider"
        width={224}
        breakpoint="lg"
        collapsedWidth="0"
        collapsible
        trigger={null}
        collapsed={collapsed}
        onBreakpoint={(broken) => { setIsMobile(broken); setCollapsed(broken); }}
        theme={admin ? 'dark' : 'light'}
        style={{
          borderRight: admin ? 'none' : '1px solid #f0f0f0',
          background: admin ? '#001529' : '#ffffff',
        }}
      >
        <div style={{ padding: '16px 20px' }}>
          <Logo height={30} dark={admin} />
          {admin && (
            <Typography.Text strong style={{ color: '#f5a800', display: 'block', marginTop: 8 }}>
              WapiX Admin
            </Typography.Text>
          )}
        </div>
        <Menu mode="inline" theme={admin ? 'dark' : 'light'} selectedKeys={[selected]} items={items} />
      </Sider>
      <Layout style={{ minWidth: 0 }}>
        <Header
          className="wapix-header"
          style={{
            background: '#fff', padding: '0 24px', display: 'flex',
            alignItems: 'center', justifyContent: 'space-between', gap: 12,
            borderBottom: '1px solid #f0f0f0',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <Button
              className="wapix-nav-toggle"
              type="text"
              icon={<MenuOutlined />}
              aria-label={collapsed ? 'Open navigation menu' : 'Close navigation menu'}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((c) => !c)}
              style={{ minWidth: 44, minHeight: 44 }}
            />
            <span className="wapix-header-logo">
              <Logo height={26} />
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <LanguageSelector compact />
            {admin && (
              <Dropdown trigger={['click']} placement="bottomRight"
                getPopupContainer={() => document.body}
                menu={{ items: [
                  { key: 'customer-health', icon: <HeartOutlined />, label: t('customerHealth'),
                    style: { minHeight: 44, display: 'flex', alignItems: 'center' },
                    onClick: () => navigate('/admin/customer-health') },
                  { key: 'customers', icon: <TeamOutlined />, label: t('customers'),
                    style: { minHeight: 44, display: 'flex', alignItems: 'center' },
                    onClick: () => navigate('/admin/customers') },
                  { key: 'middleware', icon: <ControlOutlined />, label: t('middlewareControl'),
                    style: { minHeight: 44, display: 'flex', alignItems: 'center' },
                    onClick: () => navigate('/admin/middleware') },
                ] }}>
                <Button type="text" aria-label="Admin menu"
                  icon={<EllipsisOutlined style={{ fontSize: 24 }} />}
                  style={{ minWidth: 44, minHeight: 44 }} />
              </Dropdown>
            )}
            <Typography.Text type="secondary" className="wapix-header-email" title={user?.email}>
              {user?.email}
            </Typography.Text>
            <Button icon={<LogoutOutlined />} style={{ minHeight: 44 }} onClick={() => { logout(); navigate('/'); }}>
              {t('logout')}
            </Button>
          </div>
        </Header>
        <Content className="wapix-content" style={{ maxWidth: 1200, width: '100%', margin: '0 auto' }}>
          {children}
        </Content>
      </Layout>
    </Layout>
  );
}

export function DashboardLayout() {
  return <Shell><Outlet /></Shell>;
}

export function AdminLayout() {
  const { user, loading } = useAuth();
  const { t } = useLang();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin') {
    return (
      <Result status="403" title={t('adminOnly')}
        subTitle={t('adminOnlySub')}
        extra={<Button type="primary"><Link to="/app">{t('goDashboard')}</Link></Button>} />
    );
  }
  return <Shell admin><Outlet /></Shell>;
}
