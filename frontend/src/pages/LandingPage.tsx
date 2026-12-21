import {
  ApiOutlined, CheckCircleOutlined, KeyOutlined, MessageOutlined,
  QrcodeOutlined, SafetyOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Card, Col, Collapse, Layout, Row, Space, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Plan } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Logo } from '../components/common';

const { Header, Content, Footer } = Layout;
const { Title, Paragraph, Text } = Typography;

const FALLBACK_PLANS: Plan[] = [
  { id: 'free', name: 'Free', monthly_message_limit: 100, price_inr: 0 },
  { id: 'basic', name: 'Basic', monthly_message_limit: 5000, price_inr: 499 },
  { id: 'pro', name: 'Pro', monthly_message_limit: 50000, price_inr: 1999 },
];

const FEATURES = [
  { icon: <QrcodeOutlined />, title: 'Connect in minutes',
    text: 'Scan one QR code with your WhatsApp number. No new SIM, no complicated setup.' },
  { icon: <ApiOutlined />, title: 'Simple API',
    text: 'One API key and one endpoint. Send messages from your website, app, or billing software.' },
  { icon: <MessageOutlined />, title: 'Replies via webhook',
    text: 'Customer replies land on your server instantly with a signed webhook.' },
  { icon: <SafetyOutlined />, title: 'Built-in safety limits',
    text: 'Rate limits, warm-up for new numbers, and health monitoring run automatically.' },
  { icon: <KeyOutlined />, title: 'Your keys, your control',
    text: 'Create and revoke API keys anytime. Keys are stored hashed, never in plain text.' },
  { icon: <ThunderboltOutlined />, title: 'Queue + retries',
    text: 'Messages are queued per account and retried on temporary failures, with full history.' },
];

const FAQS = [
  { key: '1', label: 'What is Wapix?',
    children: 'Wapix is a WhatsApp gateway. You connect your own WhatsApp number by scanning a QR code, get an API key, and then your software can send messages and receive replies through a simple API.' },
  { key: '2', label: 'Can I send messages to anyone?',
    children: 'No — and you should not. Wapix is for opt-in messaging only: order updates, OTP-style alerts, appointment reminders, and replies to people who messaged you first or gave permission. Cold bulk / spam messaging is not allowed and can get your number banned by WhatsApp.' },
  { key: '3', label: 'Will my number never get banned?',
    children: 'Nobody can honestly promise that. Wapix uses rate limiting, warm-up, and health monitoring to reduce risk, but WhatsApp can still restrict numbers that break its rules. Send only to people who expect your message.' },
  { key: '4', label: 'How do replies work?',
    children: 'Set a webhook URL in your dashboard. When a customer replies, Wapix sends a signed POST request to your server so your app can respond or save the conversation.' },
  { key: '5', label: 'How do I upgrade my plan?',
    children: 'Online payments are coming soon. Until then, contact us and we will upgrade your account manually.' },
];

export default function LandingPage() {
  const { user } = useAuth();
  const [plans, setPlans] = useState<Plan[]>(FALLBACK_PLANS);

  useEffect(() => {
    api.plans().then((r) => { if (r.plans?.length) setPlans(r.plans); }).catch(() => undefined);
  }, []);

  return (
    <Layout style={{ minHeight: '100vh', background: '#fff' }}>
      <Header style={{
        background: '#fff', display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', padding: '0 24px',
        borderBottom: '1px solid #f0f0f0', position: 'sticky', top: 0, zIndex: 10,
      }}>
        <Logo height={34} />
        <Space>
          {user ? (
            <Button type="primary"><Link to="/app">Open Dashboard</Link></Button>
          ) : (
            <>
              <Button type="text"><Link to="/login">Login</Link></Button>
              <Button type="primary"><Link to="/register">Start Free</Link></Button>
            </>
          )}
        </Space>
      </Header>

      <Content>
        <section style={{
          textAlign: 'center', padding: '72px 24px 56px',
          background: 'linear-gradient(180deg, #f3efff 0%, #ffffff 100%)',
        }}>
          <img src="/wapix-logo.svg" alt="Wapix" style={{ height: 72, maxWidth: '80vw' }} />
          <Title style={{ marginTop: 24, fontSize: 'clamp(30px, 5vw, 48px)' }}>
            Send WhatsApp messages<br />from your own software
          </Title>
          <Paragraph type="secondary" style={{ fontSize: 18, maxWidth: 640, margin: '0 auto 28px' }}>
            Connect your number, get an API key, and start sending order updates,
            reminders, and alerts to customers who opted in.
          </Paragraph>
          <Space size="middle" wrap>
            <Button type="primary" size="large"><Link to="/register">Create free account</Link></Button>
            <Button size="large" href="#pricing">See pricing</Button>
          </Space>
          <Paragraph type="secondary" style={{ marginTop: 16 }}>
            Free plan: 100 messages/month · No card required
          </Paragraph>
        </section>

        <section style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 24px 8px' }}>
          <Title level={2} style={{ textAlign: 'center' }}>Everything you need</Title>
          <Row gutter={[16, 16]}>
            {FEATURES.map((f) => (
              <Col key={f.title} xs={24} sm={12} lg={8}>
                <Card style={{ height: '100%' }}>
                  <div style={{ fontSize: 28, color: '#5b00e6' }}>{f.icon}</div>
                  <Title level={4} style={{ marginTop: 12 }}>{f.title}</Title>
                  <Paragraph type="secondary" style={{ marginBottom: 0 }}>{f.text}</Paragraph>
                </Card>
              </Col>
            ))}
          </Row>
        </section>

        <section style={{ maxWidth: 1100, margin: '0 auto', padding: '48px 24px 8px' }}>
          <Title level={2} style={{ textAlign: 'center' }}>How it works</Title>
          <Row gutter={[16, 16]}>
            {[
              ['1. Connect your number', 'Sign up and scan the QR code with WhatsApp on your phone.'],
              ['2. Get your API key', 'Create a key in the dashboard. It is shown once — save it safely.'],
              ['3. Send via API', 'Call one endpoint from your app. Replies come back on your webhook.'],
            ].map(([title, text]) => (
              <Col key={title} xs={24} md={8}>
                <Card style={{ height: '100%', borderTop: '4px solid #f5a800' }}>
                  <Title level={4}>{title}</Title>
                  <Paragraph type="secondary" style={{ marginBottom: 0 }}>{text}</Paragraph>
                </Card>
              </Col>
            ))}
          </Row>
          <Card style={{ marginTop: 16, background: '#141414' }}>
            <pre style={{ color: '#a6e3a1', overflowX: 'auto', margin: 0, fontSize: 13 }}>
{`curl -X POST https://api.wapix.example/api/send-message \\
  -H "x-api-key: YOUR_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"to":"919999999999","text":"Your order is shipped!","recipientOptIn":true}'`}
            </pre>
          </Card>
        </section>

        <section id="pricing" style={{ maxWidth: 1100, margin: '0 auto', padding: '48px 24px 8px' }}>
          <Title level={2} style={{ textAlign: 'center' }}>Simple pricing</Title>
          <Row gutter={[16, 16]} justify="center">
            {plans.map((plan) => (
              <Col key={plan.id} xs={24} sm={12} lg={8}>
                <Card style={{
                  height: '100%', textAlign: 'center',
                  borderColor: plan.id === 'basic' ? '#5b00e6' : undefined,
                  borderWidth: plan.id === 'basic' ? 2 : 1,
                }}>
                  <Title level={3}>{plan.name}</Title>
                  <Title level={2} style={{ margin: '8px 0' }}>
                    {plan.price_inr === 0 ? '₹0' : `₹${plan.price_inr.toLocaleString('en-IN')}`}
                    <Text type="secondary" style={{ fontSize: 14 }}> /month</Text>
                  </Title>
                  <Paragraph>
                    <CheckCircleOutlined style={{ color: '#52c41a' }} />{' '}
                    {plan.monthly_message_limit.toLocaleString('en-IN')} messages/month
                  </Paragraph>
                  <Paragraph type="secondary">
                    <CheckCircleOutlined style={{ color: '#52c41a' }} /> API keys + webhook replies
                  </Paragraph>
                  <Button type={plan.id === 'basic' ? 'primary' : 'default'} block>
                    <Link to="/register">{plan.price_inr === 0 ? 'Start free' : 'Get started'}</Link>
                  </Button>
                </Card>
              </Col>
            ))}
          </Row>
          <Paragraph type="secondary" style={{ textAlign: 'center', marginTop: 16 }}>
            Online payments coming soon — upgrades are done manually for now.
          </Paragraph>
        </section>

        <section style={{ maxWidth: 820, margin: '0 auto', padding: '48px 24px 64px' }}>
          <Title level={2} style={{ textAlign: 'center' }}>Questions</Title>
          <Collapse items={FAQS} />
          <div style={{ textAlign: 'center', marginTop: 40 }}>
            <Title level={3}>Ready to connect your number?</Title>
            <Button type="primary" size="large"><Link to="/register">Create your free account</Link></Button>
          </div>
        </section>
      </Content>

      <Footer style={{ textAlign: 'center', background: '#fafafa' }}>
        <Logo height={26} />
        <Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          Wapix is for opt-in messaging only. We never promise 100% anti-ban —
          always message people who expect to hear from you.
        </Paragraph>
      </Footer>
    </Layout>
  );
}
