import { Layout } from 'antd';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Logo } from '../components/common';
import { LanguageSelector, useLang } from '../i18n';

const { Header, Content, Footer } = Layout;

function LegalShell({ titleKey, children }: { titleKey: string; children: ReactNode }) {
  const { t } = useLang();
  return (
    <Layout style={{ minHeight: '100dvh', background: '#fff' }}>
      <Header className="wapix-landing-header" style={{
        background: '#fff', display: 'flex', alignItems: 'center', flexWrap: 'nowrap',
        justifyContent: 'space-between', padding: '8px clamp(16px, 5vw, 24px)', gap: 6,
        height: 'auto', minHeight: 64, lineHeight: 'normal',
        borderBottom: '1px solid #f0f0f0', position: 'sticky', top: 0, zIndex: 10,
      }}>
        <Link to="/" aria-label={t('backHome')} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
          <Logo height={34} />
        </Link>
        <LanguageSelector compact />
      </Header>
      <Content>
        <article className="wapix-legal">
          <Link to="/" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, fontWeight: 600 }}>
            ← {t('backHome')}
          </Link>
          <h1>{t(titleKey)}</h1>
          <p className="wapix-legal-meta">{t('legalLastUpdated')}</p>
          <p className="wapix-legal-meta">{t('legalEnglishPrevails')}</p>
          <p className="wapix-legal-meta">
            WapiX is operated by 88task Technology Private Limited, New Delhi, Sector 987, India.
          </p>
          {children}
        </article>
      </Content>
      <Footer style={{ textAlign: 'center', background: '#fafafa', padding: '32px 24px' }}>
        <Logo height={28} />
        <nav className="wapix-footer-links" aria-label="Footer">
          <Link to="/docs">{t('apiDocs')}</Link>
          <Link to="/terms">{t('termsTitle')}</Link>
          <Link to="/privacy">{t('privacyTitle')}</Link>
          <Link to="/refund">{t('refundTitle')}</Link>
        </nav>
        <p style={{ color: '#595959', margin: '8px 0 0' }}>Developed by 88 Task Limited</p>
      </Footer>
    </Layout>
  );
}

const Contact = () => (
  <>
    <h2>Contact</h2>
    <p>
      WapiX is operated by <strong>88task Technology Private Limited</strong>, New Delhi,
      Sector 987, India.
    </p>
    <p>
      For questions about this policy, email us at{' '}
      <a href="mailto:88task@win777.sbs">88task@win777.sbs</a>.
    </p>
    <p>Developed by 88 Task Limited.</p>
  </>
);

export function TermsPage() {
  return (
    <LegalShell titleKey="termsTitle">
      <p>
        These Terms &amp; Conditions (“Terms”) govern your use of WapiX (“the Service”), a software
        gateway that lets you send and receive WhatsApp messages from your own connected WhatsApp
        number through an API. By creating an account or using the Service, you agree to these Terms.
      </p>

      <h2>1. What WapiX is — and is not</h2>
      <ul>
        <li>WapiX connects to WhatsApp as a <strong>linked device</strong> on your own WhatsApp number (QR code or pairing code), similar to WhatsApp Web.</li>
        <li>WapiX is <strong>not affiliated with, endorsed by, or sponsored by WhatsApp or Meta</strong>, and it is <strong>not the official WhatsApp Business API</strong>.</li>
        <li>Because the connection is unofficial, WhatsApp may restrict, log out, or ban a number at any time under its own policies. <strong>We do not and cannot guarantee 100% anti-ban protection.</strong> Safety limits and warm-up features reduce risk; they do not remove it.</li>
        <li>You use your own number at your own risk. Do not connect a number you cannot afford to lose.</li>
      </ul>

      <h2>2. Acceptable use — opt-in only</h2>
      <ul>
        <li>Send messages <strong>only to people who have clearly opted in</strong> to receive them, or who messaged you first.</li>
        <li><strong>No spam, no cold bulk messaging, no purchased contact lists.</strong></li>
        <li>You are fully responsible for obtaining and keeping proof of consent, and for the content of every message sent through your account.</li>
        <li>Do not send unlawful, deceptive, harassing, or infringing content, and do not use the Service for fraud, impersonation, or misleading offers.</li>
        <li>We may suspend or terminate accounts that break these rules, with or without notice, to protect other customers and the Service.</li>
      </ul>

      <h2>3. Your account and API keys</h2>
      <ul>
        <li>Keep your login password and API keys secret. Anything done with your API key is treated as done by you.</li>
        <li>API keys are shown only once when created; revoke a key immediately if you believe it has leaked.</li>
        <li>Provide accurate registration details and keep them up to date.</li>
      </ul>

      <h2>4. Plans, limits and pricing</h2>
      <ul>
        <li>Plans are priced in Indian Rupees (INR) and include a monthly message limit shown on the pricing page. Messages beyond your plan limit will not be sent until the next cycle or an upgrade.</li>
        <li>Online payment is not yet enabled; upgrades are currently arranged manually. Prices and limits may change with reasonable notice on the website.</li>
        <li>The <strong>Custom plan</strong> has no fixed published price: its message limit, WhatsApp session (number) limit and price are agreed with you in writing by email (write to <a href="mailto:88task@win777.sbs">88task@win777.sbs</a>) before activation. The limits shown in your dashboard are the agreed limits.</li>
        <li>Refunds are handled under our <Link to="/refund">Refund Policy</Link>.</li>
      </ul>

      <h2>5. Availability</h2>
      <p>
        We work to keep the Service available and your session connected, but availability is on a
        best-effort basis. WhatsApp-side changes, network issues, hosting maintenance, or a logged-out
        session can interrupt sending. Message delivery also depends on WhatsApp and the recipient’s
        device, which are outside our control.
      </p>

      <h2>6. Liability</h2>
      <p>
        To the maximum extent permitted by law, WapiX is not liable for indirect or consequential
        losses, lost profits, or losses caused by a WhatsApp restriction or ban on your number,
        message content you send, or third-party services. Our total liability for any claim is
        limited to the amount you paid us in the three months before the claim.
      </p>

      <h2>7. Changes and governing law</h2>
      <p>
        We may update these Terms as the Service evolves. Material changes will be announced on the
        website or dashboard, and continued use after a change means you accept it. These Terms are
        governed by the laws of India, and disputes are subject to the jurisdiction of courts in India.
      </p>
      <Contact />
    </LegalShell>
  );
}

export function PrivacyPage() {
  return (
    <LegalShell titleKey="privacyTitle">
      <p>
        This Privacy Policy explains what data WapiX collects, why, and the choices you have.
        We collect only what is needed to run the gateway for you, and <strong>we do not sell your data</strong>.
      </p>

      <h2>1. Data we collect</h2>
      <ul>
        <li><strong>Account data:</strong> your email address and business name.</li>
        <li><strong>Credentials:</strong> your password and API keys are stored only as secure hashes — never in plain text.</li>
        <li><strong>WhatsApp session credentials:</strong> the linked-device session for your number, stored <strong>encrypted (AES-256-GCM)</strong> so your session survives server restarts. We cannot read your other WhatsApp chats from this.</li>
        <li><strong>Message data:</strong> messages you send and receive through the gateway (recipient number, text, status and timestamps) are stored so you can see history and delivery status in your dashboard.</li>
        <li><strong>Webhook settings:</strong> the webhook URL you configure and delivery logs for it.</li>
        <li><strong>Technical logs:</strong> basic server logs (timestamps, errors, request IDs) for security and debugging.</li>
      </ul>

      <h2>2. Why we use it</h2>
      <ul>
        <li>To connect your number, send and receive your messages, and deliver replies to your webhook.</li>
        <li>To enforce plan limits, safety rate-limits and anti-abuse rules.</li>
        <li>To secure accounts, investigate errors, and improve reliability.</li>
      </ul>

      <h2>3. Cookies and local storage</h2>
      <p>
        We do not use advertising or tracking cookies. Your browser’s local storage keeps your login
        token and your language choice (English / Hinglish / 中文) so the dashboard works.
      </p>

      <h2>4. Sharing and processors</h2>
      <ul>
        <li>Your messages pass through WhatsApp’s own network, under WhatsApp/Meta’s terms and privacy policy.</li>
        <li>We use a cloud hosting provider (currently Render) to run our servers and database.</li>
        <li>We share data with no one else, except where required by law.</li>
      </ul>

      <h2>5. Retention and deletion</h2>
      <ul>
        <li>Account and message data is kept while your account is active.</li>
        <li>Disconnecting/logging out your WhatsApp session deletes the stored session credentials.</li>
        <li>You may request deletion of your account and associated data at any time by emailing <a href="mailto:88task@win777.sbs">88task@win777.sbs</a>; we will delete it within a reasonable period, except records we must keep by law.</li>
      </ul>

      <h2>6. Security</h2>
      <p>
        Passwords and API keys are hashed, WhatsApp session credentials are encrypted at rest,
        traffic uses HTTPS, and access to production data is restricted. No system is perfectly
        secure, so also protect your own password and API keys.
      </p>

      <h2>7. Your rights</h2>
      <p>
        You may ask us to access, correct, or delete your personal data, and to close your account.
        Message recipients who want to stop receiving messages should contact the business that
        messaged them; that business controls its own contact list.
      </p>

      <h2>8. Changes</h2>
      <p>
        We may update this policy as the Service changes. The “last updated” date at the top will
        change, and material changes will be announced on the website or dashboard.
      </p>
      <Contact />
    </LegalShell>
  );
}

export function RefundPage() {
  return (
    <LegalShell titleKey="refundTitle">
      <p>
        This policy covers paid WapiX plans. The Free plan costs nothing, so no refund applies to it.
      </p>

      <h2>1. How payment works today</h2>
      <p>
        Online payment is not yet enabled on WapiX; paid upgrades are currently arranged manually.
        When online payments launch, this policy will be updated with the payment provider’s details.
        For the Custom plan, the price and limits (messages and WhatsApp sessions) are agreed in
        writing by email before activation, and refunds for a Custom plan follow the same rules
        below based on that agreed price and period.
      </p>

      <h2>2. When you can get a refund</h2>
      <ul>
        <li><strong>Unused period:</strong> if you cancel a paid plan, you may request a refund for the unused full months remaining, minus any amount already consumed.</li>
        <li><strong>Service failure:</strong> if the Service is unusable due to a fault on our side for a sustained period and we cannot fix it, you may request a refund for the affected period.</li>
        <li><strong>Duplicate or wrong payment:</strong> accidental duplicate payments are refunded in full.</li>
      </ul>

      <h2>3. When refunds do not apply</h2>
      <ul>
        <li>Messages already sent, or a month already used.</li>
        <li>A WhatsApp restriction or ban on your own number. As stated in our <Link to="/terms">Terms</Link>, WapiX is an unofficial linked-device gateway and no anti-ban outcome is guaranteed.</li>
        <li>Accounts suspended for spam or other breaches of the acceptable-use rules.</li>
      </ul>

      <h2>4. How to request</h2>
      <p>
        Email us at <a href="mailto:88task@win777.sbs">88task@win777.sbs</a> with your account email and payment
        details. Approved refunds are returned to the original payment method where possible, within
        a reasonable time after approval.
      </p>

      <h2>5. Cancellation</h2>
      <p>
        You may stop using the Service at any time, disconnect your WhatsApp session, and request
        account deletion as described in our <Link to="/privacy">Privacy Policy</Link>. Cancelling
        does not automatically create a refund beyond the cases above.
      </p>
      <Contact />
    </LegalShell>
  );
}
