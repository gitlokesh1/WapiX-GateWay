import {
  ApiOutlined, CheckCircleOutlined, KeyOutlined, MessageOutlined,
  QrcodeOutlined, SafetyOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Card, Col, Collapse, Layout, Row, Space, Typography } from 'antd';
import { memo, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Plan } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import { Logo } from '../components/common';
import { LanguageSelector, useLang } from '../i18n';

const { Header, Content, Footer } = Layout;
const { Title, Paragraph, Text } = Typography;

// Ant Design's default secondary text (rgba(0,0,0,0.45)) is too light for
// small body copy; #595959 keeps the muted look with readable contrast.
const SECONDARY = '#595959';
// Comfortable tap target (>=44px) for primary actions, incl. on mobile.
const TAP = { minHeight: 44 } as const;
const SECTION_PAD = 'clamp(16px, 5vw, 24px)';

const FALLBACK_PLANS: Plan[] = [
  { id: 'free', name: 'Free', monthly_message_limit: 100, price_inr: 0 },
  { id: 'basic', name: 'Basic', monthly_message_limit: 5000, price_inr: 499 },
  { id: 'pro', name: 'Pro', monthly_message_limit: 50000, price_inr: 1999 },
];

const FEATURES = [
  { icon: <QrcodeOutlined />, title: 'f1t', text: 'f1' },
  { icon: <ApiOutlined />, title: 'f2t', text: 'f2' },
  { icon: <MessageOutlined />, title: 'f3t', text: 'f3' },
  { icon: <SafetyOutlined />, title: 'f4t', text: 'f4' },
  { icon: <KeyOutlined />, title: 'f5t', text: 'f5' },
  { icon: <ThunderboltOutlined />, title: 'f6t', text: 'f6' },
];

const faqLabel = (text: string) => (
  <span style={{ fontSize: 15, fontWeight: 500 }}>{text}</span>
);

const FAQS = [
  { key: '1', label: faqLabel('What is Wapix?'),
    children: 'Wapix is a WhatsApp gateway. You connect your own WhatsApp number by scanning a QR code, get an API key, and then your software can send messages and receive replies through a simple API.' },
  { key: '2', label: faqLabel('Can I send messages to anyone?'),
    children: 'No — and you should not. Wapix is for opt-in messaging only: order updates, OTP-style alerts, appointment reminders, and replies to people who messaged you first or gave permission. Cold bulk / spam messaging is not allowed and can get your number banned by WhatsApp.' },
  { key: '3', label: faqLabel('Will my number never get banned?'),
    children: 'Nobody can honestly promise that. Wapix uses rate limiting, warm-up, and health monitoring to reduce risk, but WhatsApp can still restrict numbers that break its rules. Send only to people who expect your message.' },
  { key: '4', label: faqLabel('How do replies work?'),
    children: 'Set a webhook URL in your dashboard. When a customer replies, Wapix sends a signed POST request to your server so your app can respond or save the conversation.' },
  { key: '5', label: faqLabel('How do I upgrade my plan?'),
    children: 'Online payments are coming soon. Until then, contact us and we will upgrade your account manually.' },
];

// Animated logo (WebP, loop count = 1: plays once per page load/refresh,
// then holds the final frame). Memoized with a stable src so re-renders and
// language switches never restart the animation. Reduced-motion users get
// the static poster (final frame) instead.
const HeroLogo = memo(function HeroLogo({ alt }: { alt: string }) {
  const [reduced] = useState(
    () => typeof window !== 'undefined'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  return (
    <img
      src={reduced ? '/wapix-logo-poster.webp' : '/wapix-logo-anim.webp'}
      alt={alt}
      width={640}
      height={276}
      fetchPriority="high"
      style={{
        width: 'min(420px, 88vw)',
        height: 'auto',
        aspectRatio: '640 / 276',
        display: 'block',
        borderRadius: 20,
        // Soft shadow + light card edge so the animation's light
        // background sits intentionally on the lavender hero.
        boxShadow: '0 10px 36px rgba(91, 0, 230, 0.14)',
        border: '1px solid rgba(91, 0, 230, 0.10)',
        background: '#f4f4f4',
      }}
    />
  );
});

export default function LandingPage() {
  const { t } = useLang();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [plans, setPlans] = useState<Plan[]>(FALLBACK_PLANS);

  useEffect(() => {
    api.plans().then((r) => { if (r.plans?.length) setPlans(r.plans); }).catch(() => undefined);
  }, []);

  return (
    <Layout style={{ minHeight: '100dvh', background: '#fff' }}>
      <Header className="wapix-landing-header" style={{
        background: '#fff', display: 'flex', alignItems: 'center', flexWrap: 'nowrap',
        justifyContent: 'space-between', padding: `8px ${SECTION_PAD}`, gap: 6,
        height: 'auto', minHeight: 64, lineHeight: 'normal',
        borderBottom: '1px solid #f0f0f0', position: 'sticky', top: 0, zIndex: 10,
      }}>
        <Logo height={34} />
        <Space size={2} wrap={false} className="wapix-landing-actions">
          <LanguageSelector compact />
          {user ? (
            <Button type="primary" size="large" style={TAP} onClick={() => navigate('/app')}>
              {t('openDashboard')}
            </Button>
          ) : (
            <>
              <Button type="text" size="large" style={TAP} onClick={() => navigate('/login')}>
                {t('login')}
              </Button>
              <Button type="primary" size="large" style={TAP} onClick={() => navigate('/register')}>
                {t('startFree')}
              </Button>
            </>
          )}
        </Space>
      </Header>

      <Content>
        <section style={{
          textAlign: 'center',
          padding: `clamp(40px, 8vw, 72px) ${SECTION_PAD} clamp(40px, 7vw, 56px)`,
          background: 'linear-gradient(180deg, #f3efff 0%, #ffffff 100%)',
        }}>
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <HeroLogo alt={t('logoAlt')} />
          </div>
          <Title style={{
            marginTop: 24, marginBottom: 16,
            fontSize: 'clamp(30px, 5vw, 48px)', lineHeight: 1.2,
          }}>
            {t('heroTitle')}
          </Title>
          <Paragraph style={{
            color: SECONDARY, lineHeight: 1.6,
            fontSize: 'clamp(16px, 4.5vw, 18px)', maxWidth: 640, margin: '0 auto 28px',
          }}>
{t('heroSub')}
          </Paragraph>
          <div style={{
            display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center',
          }}>
            <Button type="primary" size="large" style={{ ...TAP, minWidth: 190 }}
              onClick={() => navigate('/register')}>
              {t('createFreeAccount')}
            </Button>
            <Button size="large" href="#pricing" style={{ ...TAP, minWidth: 130 }}>
              {t('seePricing')}
            </Button>
          </div>
          <Paragraph style={{ color: SECONDARY, marginTop: 16, marginBottom: 0 }}>
            {t('freePlanNote')}
          </Paragraph>
        </section>

        <section style={{ maxWidth: 1100, margin: '0 auto', padding: `24px ${SECTION_PAD} 8px` }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('everything')}</Title>
          <Row gutter={[16, 16]}>
            {FEATURES.map((f) => (
              <Col key={f.title} xs={24} sm={12} lg={8}>
                <Card style={{ height: '100%' }}>
                  <div style={{ fontSize: 28, lineHeight: 1, color: '#5b00e6' }}>{f.icon}</div>
                  <Title level={4} style={{ marginTop: 12, marginBottom: 8 }}>{t(f.title)}</Title>
                  <Paragraph style={{ color: SECONDARY, lineHeight: 1.6, marginBottom: 0 }}>
                    {t(f.text)}
                  </Paragraph>
                </Card>
              </Col>
            ))}
          </Row>
        </section>

        <section style={{ maxWidth: 1100, margin: '0 auto', padding: `48px ${SECTION_PAD} 8px` }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('howItWorks')}</Title>
          <Row gutter={[16, 16]}>
            {[
              ['s1t', 's1'],
              ['s2t', 's2'],
              ['s3t', 's3'],
            ].map(([title, text]) => (
              <Col key={title} xs={24} md={8}>
                <Card style={{ height: '100%', borderTop: '4px solid #f5a800' }}>
                  <Title level={4} style={{ marginTop: 0, marginBottom: 8 }}>{t(title)}</Title>
                  <Paragraph style={{ color: SECONDARY, lineHeight: 1.6, marginBottom: 0 }}>
                    {t(text)}
                  </Paragraph>
                </Card>
              </Col>
            ))}
          </Row>
          <Card style={{ marginTop: 16, background: '#141414' }}>
            <pre style={{
              color: '#a6e3a1', margin: 0, lineHeight: 1.6,
              fontSize: 'clamp(11.5px, 3.2vw, 13px)',
              // Wrap instead of clipping/scrolling sideways on mobile.
              whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
            }}>
{`curl -X POST https://api.wapix.example/api/send-message \\
  -H "x-api-key: YOUR_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"to":"919999999999","text":"Your order is shipped!","recipientOptIn":true}'`}
            </pre>
          </Card>
        </section>

        <section id="pricing" style={{
          maxWidth: 1100, margin: '0 auto', padding: `48px ${SECTION_PAD} 8px`,
          scrollMarginTop: 72, // keep heading clear of the sticky header
        }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('simplePricing')}</Title>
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
                    <Text style={{ color: SECONDARY, fontSize: 14 }}> {t('perMonth')}</Text>
                  </Title>
                  <Paragraph>
                    <CheckCircleOutlined style={{ color: '#52c41a' }} />{' '}
                    {plan.monthly_message_limit.toLocaleString('en-IN')} {t('messagesMonth')}
                  </Paragraph>
                  <Paragraph style={{ color: SECONDARY }}>
                    <CheckCircleOutlined style={{ color: '#52c41a' }} /> {t('apiKeysWebhook')}
                  </Paragraph>
                  <Button type={plan.id === 'basic' ? 'primary' : 'default'} block
                    size="large" style={TAP} onClick={() => navigate('/register')}>
                    {plan.price_inr === 0 ? t('startFree') : t('getStarted')}
                  </Button>
                </Card>
              </Col>
            ))}
          </Row>
          <Paragraph style={{ color: SECONDARY, textAlign: 'center', marginTop: 16 }}>
            {t('paymentsSoon')}
          </Paragraph>
        </section>

        <section style={{ maxWidth: 820, margin: '0 auto', padding: `48px ${SECTION_PAD} 64px` }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('questions')}</Title>
          <Collapse items={FAQS} />
          <div style={{ textAlign: 'center', marginTop: 40 }}>
            <Title level={3}>{t('readyConnect')}</Title>
            <Button type="primary" size="large" style={{ ...TAP, maxWidth: '100%' }}
              onClick={() => navigate('/register')}>
              {t('createFreeAccount')}
            </Button>
          </div>
        </section>
      </Content>

      <Footer style={{ textAlign: 'center', background: '#fafafa', padding: '32px 24px' }}>
        <Logo height={28} />
        <Paragraph style={{
          color: SECONDARY, lineHeight: 1.6, maxWidth: 640,
          margin: '12px auto 0',
        }}>
{t('footerNote')}
        </Paragraph>
      </Footer>
    </Layout>
  );
}
