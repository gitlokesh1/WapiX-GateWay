import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Logo } from '../components/common';

const { Title, Paragraph } = Typography;

function AuthShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{
      minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: 24, background: 'linear-gradient(180deg, #f3efff 0%, #ffffff 100%)',
    }}>
      <Card style={{ width: '100%', maxWidth: 420 }}>
        <div style={{ textAlign: 'center', marginBottom: 16 }}><Logo height={44} /></div>
        <Title level={3} style={{ textAlign: 'center' }}>{title}</Title>
        {children}
      </Card>
    </div>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <AuthShell title="Welcome back">
      {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
      <Form layout="vertical" onFinish={async (values) => {
        setBusy(true); setError(null);
        try {
          const user = await login(values.email, values.password);
          navigate(user.role === 'admin' ? '/admin' : '/app');
        } catch (err: any) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Form.Item name="email" label="Email"
          rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
          <Input autoComplete="email" placeholder="you@business.com" />
        </Form.Item>
        <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter your password' }]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={busy}>Login</Button>
      </Form>
      <Paragraph style={{ textAlign: 'center', marginTop: 16, marginBottom: 0 }}>
        New to Wapix? <Link to="/register">Create free account</Link>
      </Paragraph>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <AuthShell title="Create your free account">
      {error && <Alert type="error" message={error} showIcon style={{ marginBottom: 16 }} />}
      <Form layout="vertical" onFinish={async (values) => {
        setBusy(true); setError(null);
        try {
          const user = await register(values.email, values.password, values.businessName);
          navigate(user.role === 'admin' ? '/admin' : '/app/connect');
        } catch (err: any) { setError(err.message); } finally { setBusy(false); }
      }}>
        <Form.Item name="businessName" label="Business name"
          rules={[{ required: true, message: 'Enter your business name' }]}>
          <Input placeholder="My Shop" />
        </Form.Item>
        <Form.Item name="email" label="Email"
          rules={[{ required: true, type: 'email', message: 'Enter a valid email' }]}>
          <Input autoComplete="email" placeholder="you@business.com" />
        </Form.Item>
        <Form.Item name="password" label="Password"
          rules={[{ required: true, min: 8, message: 'At least 8 characters' }]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={busy}>Create account</Button>
      </Form>
      <Paragraph style={{ textAlign: 'center', marginTop: 16, marginBottom: 0 }}>
        Already have an account? <Link to="/login">Login</Link>
      </Paragraph>
    </AuthShell>
  );
}
