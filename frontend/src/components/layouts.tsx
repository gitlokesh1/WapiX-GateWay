import {
  ApiOutlined, DashboardOutlined, KeyOutlined, LogoutOutlined, MessageOutlined,
  QrcodeOutlined, SendOutlined, SettingOutlined, ShopOutlined, TeamOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Layout, Menu, Result, Typography } from 'antd';
import { Link, Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Logo } from './common';

const { Header, Sider, Content } = Layout;

function Shell({ admin, children }: { admin?: boolean; children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const customerItems = [
    { key: '/app', icon: <DashboardOutlined />, label: <Link to="/app">Overview</Link> },
    { key: '/app/connect', icon: <QrcodeOutlined />, label: <Link to="/app/connect">Connect WhatsApp</Link> },
    { key: '/app/api-keys', icon: <KeyOutlined />, label: <Link to="/app/api-keys">API Keys</Link> },
    { key: '/app/send', icon: <SendOutlined />, label: <Link to="/app/send">Send Message</Link> },
    { key: '/app/messages', icon: <MessageOutlined />, label: <Link to="/app/messages">Messages</Link> },
    { key: '/app/webhook', icon: <ApiOutlined />, label: <Link to="/app/webhook">Webhook</Link> },
    { key: '/app/plans', icon: <ShopOutlined />, label: <Link to="/app/plans">Plans</Link> },
    ...(user?.role === 'admin'
      ? [{ key: '/admin', icon: <SettingOutlined />, label: <Link to="/admin">WapiX Admin</Link> }]
      : []),
  ];
  const adminItems = [
    { key: '/admin', icon: <DashboardOutlined />, label: <Link to="/admin">Overview</Link> },
    { key: '/admin/customers', icon: <TeamOutlined />, label: <Link to="/admin/customers">Customers</Link> },
    { key: '/app', icon: <ThunderboltOutlined />, label: <Link to="/app">Customer Dashboard</Link> },
  ];
  const items = admin ? adminItems : customerItems;
  const selected = items
    .map((i) => i.key)
    .filter((k) => location.pathname === k || location.pathname.startsWith(`${k}/`))
    .sort((a, b) => b.length - a.length)[0] ?? items[0].key;

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider breakpoint="lg" collapsedWidth="0" theme={admin ? 'dark' : 'light'}
        style={{ borderRight: '1px solid #f0f0f0' }}>
        <div style={{ padding: '16px 20px' }}>
          <Logo height={30} />
          {admin && (
            <Typography.Text strong style={{ color: '#f5a800', display: 'block', marginTop: 6 }}>
              WapiX Admin
            </Typography.Text>
          )}
        </div>
        <Menu mode="inline" theme={admin ? 'dark' : 'light'} selectedKeys={[selected]} items={items} />
      </Sider>
      <Layout>
        <Header style={{
          background: '#fff', padding: '0 24px', display: 'flex',
          alignItems: 'center', justifyContent: 'flex-end', gap: 16,
          borderBottom: '1px solid #f0f0f0',
        }}>
          <Typography.Text type="secondary">{user?.email}</Typography.Text>
          <Button icon={<LogoutOutlined />} onClick={() => { logout(); navigate('/'); }}>
            Logout
          </Button>
        </Header>
        <Content style={{ padding: 24, maxWidth: 1200, width: '100%', margin: '0 auto' }}>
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
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== 'admin') {
    return (
      <Result status="403" title="Admin access only"
        subTitle="This panel is for the WapiX team. Your account does not have the admin role."
        extra={<Button type="primary"><Link to="/app">Go to my dashboard</Link></Button>} />
    );
  }
  return <Shell admin><Outlet /></Shell>;
}
