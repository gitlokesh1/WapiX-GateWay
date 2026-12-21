import {
  ApiOutlined, CheckCircleOutlined, KeyOutlined, MessageOutlined,
  QrcodeOutlined, SafetyOutlined, TeamOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { Button, Card, Col, Collapse, Layout, Row, Space, Typography } from 'antd';
import { memo, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Plan } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import CodeWindow from '../components/CodeWindow';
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
  { id: 'free', name: 'Free', monthly_message_limit: 100, price_inr: 0, max_sessions: 1 },
  { id: 'basic', name: 'Basic', monthly_message_limit: 5000, price_inr: 499, max_sessions: 5 },
  { id: 'pro', name: 'Pro', monthly_message_limit: 50000, price_inr: 1999, max_sessions: 25 },
  { id: 'custom', name: 'Custom', monthly_message_limit: 500000, price_inr: 0, max_sessions: 500, is_custom: 1 },
];

const FEATURES = [
  { icon: <QrcodeOutlined />, title: 'f1t', text: 'f1' },
  { icon: <ApiOutlined />, title: 'f2t', text: 'f2' },
  { icon: <MessageOutlined />, title: 'f3t', text: 'f3' },
  { icon: <SafetyOutlined />, title: 'f4t', text: 'f4' },
  { icon: <KeyOutlined />, title: 'f5t', text: 'f5' },
  { icon: <ThunderboltOutlined />, title: 'f6t', text: 'f6' },
];

// Inline SVG step icons (generic chat/QR, key/shield, terminal/bolt).
const StepIcon1 = () => (
  <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true">
    <path d="M10 6h20a6 6 0 0 1 6 6v12a6 6 0 0 1-6 6H18l-8 7v-7a6 6 0 0 1-4-5.6V12a6 6 0 0 1 4-6z" fill="#25c05e" />
    <path d="M13 15h14M13 20h9" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
    <g fill="#5b00e6">
      <rect x="30" y="28" width="13" height="13" rx="2.5" fill="#fff" stroke="#5b00e6" strokeWidth="1.6" />
      <rect x="33" y="31" width="3.4" height="3.4" /><rect x="38" y="31" width="2.4" height="2.4" />
      <rect x="33" y="36.5" width="2.4" height="2.4" /><rect x="37.5" y="36" width="3.4" height="3.4" />
    </g>
  </svg>
);
const StepIcon2 = () => (
  <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true">
    <path d="M24 4l14 5v11c0 10-6 18-14 22C16 38 10 30 10 20V9z" fill="#f5a800" />
    <path d="M24 8l10 3.6V20c0 7.6-4.3 13.8-10 17.2C18.3 33.8 14 27.6 14 20v-8.4z" fill="#ffbe2e" />
    <circle cx="21" cy="21" r="4.6" fill="none" stroke="#fff" strokeWidth="3" />
    <path d="M24.5 24.5L31 31m-3.2-.2l2.8-2.8" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" />
  </svg>
);
const StepIcon3 = () => (
  <svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true">
    <rect x="6" y="9" width="30" height="24" rx="4" fill="#5b00e6" />
    <path d="M12 17l6 5-6 5M21 28h8" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    <path d="M36 22l-7 12h6l-2.5 9L41 30h-6.5l3-8z" fill="#14b8a6" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);

const STEPS = [
  { n: '01', icon: <StepIcon1 />, title: 's1t', text: 's1', chip: 'chipInstantSync' },
  { n: '02', icon: <StepIcon2 />, title: 's2t', text: 's2', chip: 'chipSecured' },
  { n: '03', icon: <StepIcon3 />, title: 's3t', text: 's3', chip: 'chipLiveSeconds' },
];

const faqLabel = (text: string) => (
  <span style={{ fontSize: 15, fontWeight: 500 }}>{text}</span>
);

const FAQ_KEYS = [
  ['faq1q', 'faq1a'],
  ['faq2q', 'faq2a'],
  ['faq3q', 'faq3a'],
  ['faq4q', 'faq4a'],
  ['faq5q', 'faq5a'],
] as const;

// Animated logo (transparent WebP, loop count = 1: plays once per page
// load/refresh, then holds the final frame). Memoized with a stable src so
// re-renders and language switches never restart the animation.
// Reduced-motion users get the static poster (final frame) instead.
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
        // Transparent animation: the logo floats directly on the hero
        // background — no card border, shadow, or box behind it.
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
            <Button type="primary" size="large" style={TAP} onClick={() => navigate(user.role === 'admin' ? '/admin' : '/app')}>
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
              onClick={() => navigate(user ? (user.role === 'admin' ? '/admin' : '/app') : '/register')}>
              {user ? t('openDashboard') : t('createFreeAccount')}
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
          <Card style={{ marginTop: 16, borderColor: '#d9c2ff', background: '#faf7ff' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
              <div style={{ fontSize: 28, lineHeight: 1, color: '#5b00e6' }}><TeamOutlined /></div>
              <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                <Title level={4} style={{ marginTop: 0, marginBottom: 8 }}>{t('f7t')}</Title>
                <Paragraph style={{ color: SECONDARY, lineHeight: 1.6, marginBottom: 0 }}>
                  {t('f7')}
                </Paragraph>
              </div>
            </div>
          </Card>
        </section>

        <section style={{ maxWidth: 1100, margin: '0 auto', padding: `48px ${SECTION_PAD} 8px` }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('howItWorks')}</Title>
          <div className="wapix-steps">
            {STEPS.map((s, i) => (
              <div key={s.n} className={`wapix-step wapix-step-${i + 1}`}>
                <div className="wapix-step-iconwrap">
                  <span className="wapix-step-badge">{s.n}</span>
                  <div className="wapix-step-icon">{s.icon}</div>
                </div>
                <div className="wapix-step-body">
                  <h3 className="wapix-step-title">{t(s.title)}</h3>
                  <p className="wapix-step-text">{t(s.text)}</p>
                  <span className="wapix-step-chip">{t(s.chip)}</span>
                </div>
              </div>
            ))}
          </div>
          <CodeWindow />
          <div style={{ textAlign: 'center', marginTop: 16 }}>
            <Link to="/docs" style={{
              display: 'inline-flex', alignItems: 'center', minHeight: 44,
              fontWeight: 600, color: '#5b00e6',
            }}>
              {t('viewApiDocs')} →
            </Link>
          </div>
        </section>

        <section id="pricing" style={{
          maxWidth: 1100, margin: '0 auto', padding: `48px ${SECTION_PAD} 8px`,
          scrollMarginTop: 72, // keep heading clear of the sticky header
        }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('simplePricing')}</Title>
          <Row gutter={[16, 16]} justify="center">
            {plans.map((plan) => {
              const isCustom = Boolean(plan.is_custom) || plan.id === 'custom';
              return (
              <Col key={plan.id} xs={24} sm={12} lg={6}>
                <Card style={{
                  height: '100%', textAlign: 'center',
                  borderColor: plan.id === 'basic' ? '#5b00e6' : undefined,
                  borderWidth: plan.id === 'basic' ? 2 : 1,
                }}>
                  <Title level={3}>{plan.name}</Title>
                  <Title level={2} style={{ margin: '8px 0' }}>
                    {isCustom ? t('customPlanPrice')
                      : plan.price_inr === 0 ? '₹0' : `₹${plan.price_inr.toLocaleString('en-IN')}`}
                    {!isCustom && <Text style={{ color: SECONDARY, fontSize: 14 }}> {t('perMonth')}</Text>}
                  </Title>
                  {isCustom ? (
                    <>
                      <Paragraph>
                        <CheckCircleOutlined style={{ color: '#52c41a' }} /> {t('customFeatureSessions')}
                      </Paragraph>
                      <Paragraph>
                        <CheckCircleOutlined style={{ color: '#52c41a' }} /> {t('customFeatureMessages')}
                      </Paragraph>
                      <Paragraph style={{ color: SECONDARY }}>
                        <CheckCircleOutlined style={{ color: '#52c41a' }} /> {t('customFeatureSupport')}
                      </Paragraph>
                    </>
                  ) : (
                    <>
                      <Paragraph>
                        <CheckCircleOutlined style={{ color: '#52c41a' }} />{' '}
                        {plan.monthly_message_limit.toLocaleString('en-IN')} {t('messagesMonth')}
                      </Paragraph>
                      {plan.max_sessions !== undefined && (
                        <Paragraph>
                          <CheckCircleOutlined style={{ color: '#52c41a' }} />{' '}
                          {plan.max_sessions === 1 ? t('whatsappNumberOne')
                            : t('whatsappNumbers', { count: plan.max_sessions })}
                        </Paragraph>
                      )}
                      <Paragraph style={{ color: SECONDARY }}>
                        <CheckCircleOutlined style={{ color: '#52c41a' }} /> {t('apiKeysWebhook')}
                      </Paragraph>
                    </>
                  )}
                  {isCustom ? (
                    <Button type="primary" block size="large" style={TAP}
                      href="mailto:88task@win777.sbs">
                      {t('talkToUs')}
                    </Button>
                  ) : (
                    <Button type={plan.id === 'basic' ? 'primary' : 'default'} block
                      size="large" style={TAP} onClick={() => navigate('/register')}>
                      {plan.price_inr === 0 ? t('startFree') : t('getStarted')}
                    </Button>
                  )}
                </Card>
              </Col>
              );
            })}
          </Row>
          <Paragraph style={{ color: SECONDARY, textAlign: 'center', marginTop: 16 }}>
            {t('paymentsSoon')}
          </Paragraph>
        </section>

        <section style={{ maxWidth: 820, margin: '0 auto', padding: `48px ${SECTION_PAD} 64px` }}>
          <Title level={2} style={{ textAlign: 'center' }}>{t('questions')}</Title>
          <Collapse items={FAQ_KEYS.map(([q, a], i) => ({ key: String(i + 1), label: faqLabel(t(q)), children: t(a) }))} />
          <div style={{ textAlign: 'center', marginTop: 40 }}>
            <Title level={3}>{t('readyConnect')}</Title>
            <Button type="primary" size="large" style={{ ...TAP, maxWidth: '100%' }}
              onClick={() => navigate(user ? (user.role === 'admin' ? '/admin' : '/app') : '/register')}>
              {user ? t('openDashboard') : t('createFreeAccount')}
            </Button>
          </div>
        </section>
      </Content>

      <Footer style={{ textAlign: 'center', background: '#fafafa', padding: '32px 24px' }}>
        <Logo height={28} />
        <nav className="wapix-footer-links" aria-label={t('footerNav')}>
          <Link to="/docs">{t('apiDocs')}</Link>
          <Link to="/terms">{t('termsTitle')}</Link>
          <Link to="/privacy">{t('privacyTitle')}</Link>
          <Link to="/refund">{t('refundTitle')}</Link>
        </nav>
        <Paragraph style={{
          color: SECONDARY, lineHeight: 1.6, maxWidth: 640,
          margin: '12px auto 0',
        }}>
{t('footerNote')}
        </Paragraph>
        <Paragraph style={{ color: SECONDARY, margin: '12px 0 0' }}>
          {t('developedBy')}
        </Paragraph>
      </Footer>
    </Layout>
  );
}
