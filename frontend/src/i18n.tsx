import { Select } from 'antd';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'en' | 'hi' | 'zh';
export const LANG_KEY = 'wapix_lang';

export function getLang(): Lang {
  try {
    const v = localStorage.getItem(LANG_KEY);
    if (v === 'en' || v === 'hi' || v === 'zh') return v;
  } catch { /* ignore */ }
  return 'en';
}

// [English, Hinglish, Chinese Simplified]
const DICT: Record<string, [string, string, string]> = {
  overview: ['Overview', 'Overview', '概览'],
  connectWhatsApp: ['Connect WhatsApp', 'WhatsApp connect karo', '连接 WhatsApp'],
  apiKeys: ['API Keys', 'API Keys', 'API 密钥'],
  sendMessage: ['Send Message', 'Message bhejo', '发送消息'],
  messages: ['Messages', 'Messages', '消息'],
  webhook: ['Webhook', 'Webhook', 'Webhook'],
  plans: ['Plans', 'Plans', '套餐'],
  customers: ['Customers', 'Customers', '客户'],
  middlewareControl: ['Middleware Control', 'Middleware Control', '中间件控制'],
  customerHealth: ['Customer Health', 'Customer Health', '客户健康'],
  customerDashboard: ['Customer Dashboard', 'Customer Dashboard', '客户控制台'],
  adminHome: ['Admin Home', 'Admin Home', '管理首页'],
  logout: ['Logout', 'Logout', '退出登录'],
  login: ['Login', 'Login', '登录'],
  startFree: ['Start Free', 'Free shuru', '免费开始'],
  openDashboard: ['Open Dashboard', 'Dashboard kholo', '打开控制台'],
  refresh: ['Refresh', 'Refresh karo', '刷新'],
  retry: ['Retry', 'Phir try karo', '重试'],
  save: ['Save', 'Save karo', '保存'],
  cancel: ['Cancel', 'Cancel karo', '取消'],
  copy: ['Copy', 'Copy karo', '复制'],
  copyError: ['Copy error', 'Error copy karo', '复制错误'],
  delete: ['Delete', 'Delete karo', '删除'],
  search: ['Search', 'Search karo', '搜索'],
  pause: ['Pause', 'Pause karo', '暂停'],
  resume: ['Resume', 'Resume karo', '恢复'],
  language: ['Language', 'Language', '语言'],
  logoAlt: ['Wapix logo', 'Wapix logo', 'Wapix 标志'],
  heroTitle: ['Send WhatsApp messages from your own software', 'Apne software se WhatsApp message bhejo', '通过您自己的软件发送 WhatsApp 消息'],
  heroSub: ['Connect your number, get an API key, and start sending order updates, reminders, and alerts to customers who opted in.', 'Apna number connect karo, API key lo, aur un customers ko order update, reminder aur alert bhejo jinhone permission di hai.', '连接您的号码，获取 API 密钥，开始向已授权的客户发送订单更新、提醒和通知。'],
  createFreeAccount: ['Create free account', 'Free account banao', '创建免费账户'],
  seePricing: ['See pricing', 'Price dekho', '查看价格'],
  freePlanNote: ['Free plan: 100 messages/month · No card required', 'Free plan: 100 message/month · Card nahi chahiye', '免费套餐：每月 100 条消息 · 无需银行卡'],
  everything: ['Everything you need', 'Jo kuch chahiye, sab hai', '您需要的一切'],
  howItWorks: ['How it works', 'Kaise kaam karta hai', '如何运作'],
  simplePricing: ['Simple pricing', 'Simple price', '简单定价'],
  questions: ['Questions', 'Sawal jawab', '常见问题'],
  readyConnect: ['Ready to connect your number?', 'Apna number connect karne ke liye taiyaar ho?', '准备好连接您的号码了吗？'],
  perMonth: ['/month', '/month', '/月'],
  messagesMonth: ['messages/month', 'message/month', '条消息/月'],
  apiKeysWebhook: ['API keys + webhook replies', 'API keys + webhook replies', 'API 密钥 + Webhook 回复'],
  getStarted: ['Get started', 'Shuru karo', '开始使用'],
  paymentsSoon: ['Online payments coming soon — upgrades are done manually for now.', 'Online payment jald aa raha hai — abhi upgrade manually hota hai.', '在线支付即将推出 — 目前升级为人工处理。'],
  footerNote: ['Wapix is for opt-in messaging only. We never promise 100% anti-ban — always message people who expect to hear from you.', 'Wapix sirf permission wale message ke liye hai. Hum 100% anti-ban ka vaada nahi karte — hamesha unhi ko message karo jo expect karte hain.', 'Wapix 仅用于已授权的消息。我们从不承诺 100% 防封 — 请始终只向期待收到消息的人发送。'],
  f1t: ['Connect in minutes', 'Minutes mein connect', '几分钟内连接'],
  f1: ['Scan one QR code with your WhatsApp number. No new SIM, no complicated setup.', 'WhatsApp se ek QR code scan karo. Nayi SIM nahi, mushkil setup nahi.', '用您的 WhatsApp 号码扫描一个二维码。无需新 SIM，设置简单。'],
  f2t: ['Simple API', 'Simple API', '简单 API'],
  f2: ['One API key and one endpoint. Send messages from your website, app, or billing software.', 'Ek API key aur ek endpoint. Website, app ya billing software se message bhejo.', '一个 API 密钥和一个接口。从您的网站、应用或计费软件发送消息。'],
  f3t: ['Replies via webhook', 'Webhook se replies', '通过 Webhook 接收回复'],
  f3: ['Customer replies land on your server instantly with a signed webhook.', 'Customer ke replies signed webhook se turant aapke server par aate hain.', '客户回复会通过签名的 Webhook 立即发送到您的服务器。'],
  f4t: ['Built-in safety limits', 'Safety limit pehle se hai', '内置安全限制'],
  f4: ['Rate limits, warm-up for new numbers, and health monitoring run automatically.', 'Rate limit, naye number ka warm-up aur health monitoring khud chalta hai.', '速率限制、新号码预热和健康监控自动运行。'],
  f5t: ['Your keys, your control', 'Aapki keys, aapka control', '您的密钥，您来控制'],
  f5: ['Create and revoke API keys anytime. Keys are stored hashed, never in plain text.', 'API key kabhi bhi banao ya band karo. Keys hashed save hoti hain, plain text mein nahi.', '随时创建和撤销 API 密钥。密钥以哈希形式存储，绝不明文保存。'],
  f6t: ['Queue + retries', 'Queue + retries', '队列 + 重试'],
  f6: ['Messages are queued per account and retried on temporary failures, with full history.', 'Har account ke message queue mein jate hain aur temporary fail par phir try hote hain, poori history ke saath.', '消息按账户排队，临时失败时自动重试，并保留完整记录。'],
  s1t: ['1. Connect your number', '1. Apna number connect karo', '1. 连接您的号码'],
  s1: ['Sign up and scan the QR code with WhatsApp on your phone.', 'Sign up karo aur phone ke WhatsApp se QR code scan karo.', '注册后用手机 WhatsApp 扫描二维码。'],
  s2t: ['2. Get your API key', '2. API key lo', '2. 获取 API 密钥'],
  s2: ['Create a key in the dashboard. It is shown once — save it safely.', 'Dashboard mein key banao. Woh ek baar dikhti hai — safe rakh lo.', '在控制台创建密钥。它只显示一次 — 请妥善保存。'],
  s3t: ['3. Send via API', '3. API se bhejo', '3. 通过 API 发送'],
  s3: ['Call one endpoint from your app. Replies come back on your webhook.', 'Apni app se ek endpoint call karo. Replies webhook par wapas aate hain.', '从您的应用调用一个接口。回复会通过 Webhook 返回。'],
  welcomeBack: ['Welcome back', 'Wapas swagat hai', '欢迎回来'],
  createAccount: ['Create account', 'Account banao', '创建账户'],
  businessName: ['Business name', 'Business ka naam', '商家名称'],
  email: ['Email', 'Email', '邮箱'],
  password: ['Password', 'Password', '密码'],
  validEmail: ['Enter a valid email', 'Sahi email dalo', '请输入有效的邮箱'],
  enterPassword: ['Enter your password', 'Apna password dalo', '请输入密码'],
  enterBusiness: ['Enter your business name', 'Business ka naam dalo', '请输入商家名称'],
  atLeast8: ['At least 8 characters', 'Kam se kam 8 akshar', '至少 8 个字符'],
  yourPassword: ['Your password', 'Aapka password', '您的密码'],
  newToWapix: ['New to Wapix?', 'Wapix par naye ho?', '初次使用 Wapix？'],
  alreadyAccount: ['Already have an account?', 'Pehle se account hai?', '已有账户？'],
  sessionExpired: ['Your session expired. Please login again.', 'Session khatm ho gaya. Phir se login karo.', '您的会话已过期，请重新登录。'],
  currentPlan: ['Current plan', 'Abhi wala plan', '当前套餐'],
  messagesThisMonth: ['Messages this month', 'Is month ke message', '本月消息'],
  remaining: ['Remaining', 'Bache hue', '剩余'],
  whatsappSession: ['WhatsApp session', 'WhatsApp session', 'WhatsApp 会话'],
  quickStart: ['Quick start', 'Quick start', '快速开始'],
  sendTest: ['Send test message', 'Test message bhejo', '发送测试消息'],
  createApiKey: ['Create API key', 'API key banao', '创建 API 密钥'],
  saveApiKey: ['Save your API key now', 'API key abhi save kar lo', '立即保存您的 API 密钥'],
  saveWebhook: ['Save webhook', 'Webhook save karo', '保存 Webhook'],
  yourPlan: ['Your plan', 'Aapka plan', '您的套餐'],
  upgrade: ['Upgrade', 'Upgrade karo', '升级'],
  disconnect: ['Disconnect', 'Disconnect karo', '断开连接'],
  restartSession: ['Restart session', 'Session wapas lao', '恢复会话'],
  restartSessionHint: ['Your number is still linked in WhatsApp. Restart brings the session back without QR or pairing code.', 'Aapka number WhatsApp mein abhi bhi linked hai. Session wapas lao dabane se bina QR ya pairing code ke connection wapas aa jayega.', '您的号码仍在 WhatsApp 中保持关联。点击恢复会话即可重新连接，无需二维码或配对码。'],
  restarting: ['Restarting session...', 'Session wapas la rahe hain...', '正在恢复会话...'],
  sessionRestarting: ['Session is reconnecting. This page keeps checking — Connected will appear here.', 'Session phir se jud raha hai. Ye page check karta rahega — Connected yahi dikh jayega.', '会话正在重新连接。本页面会持续检查 — 连接成功后会在此显示。'],
  errNoStoredSession: ['No saved session to restart. Connect via QR or pairing code first.', 'Wapas lane ke liye koi saved session nahi hai. Pehle QR ya pairing code se connect karo.', '没有可恢复的已保存会话。请先通过二维码或配对码连接。'],
  logoutNumber: ['Logout number', 'Number logout karo', '退出该号码'],
  getPairingCode: ['Get pairing code', 'Pairing code lo', '获取配对码'],
  adminOverview: ['WapiX Admin — Overview', 'WapiX Admin — Overview', 'WapiX 管理 — 概览'],
  adminCustomers: ['WapiX Admin — Customers', 'WapiX Admin — Customers', 'WapiX 管理 — 客户'],
  totalUsers: ['Total users', 'Total users', '用户总数'],
  customersTenants: ['Customers (tenants)', 'Customers (tenants)', '客户（租户）'],
  activeSessions: ['Active WhatsApp sessions', 'Active WhatsApp sessions', '活跃的 WhatsApp 会话'],
  totalMessages: ['Total messages', 'Total messages', '消息总数'],
  disabledCustomers: ['Disabled customers', 'Disabled customers', '已禁用的客户'],
  customersByPlan: ['Customers by plan', 'Plan ke hisaab se customers', '按套餐划分的客户'],
  noCustomers: ['No customers yet', 'Abhi koi customer nahi hai', '暂无客户'],
  adminOnly: ['Admin access only', 'Sirf admin ke liye hai', '仅限管理员访问'],
  adminOnlySub: ['This panel is for the WapiX team. Your account does not have the admin role.', 'Ye panel WapiX team ke liye hai. Aapke account mein admin role nahi hai.', '此面板供 WapiX 团队使用。您的账户没有管理员角色。'],
  goDashboard: ['Go to my dashboard', 'Mere dashboard par jao', '前往我的控制台'],
  pageNotFound: ['Page not found', 'Page nahi mila', '页面未找到'],
  pageMoved: ["This page doesn't exist or may have moved.", 'Ye page hai hi nahi ya kahin aur chala gaya hai.', '此页面不存在或已移动。'],
  goHome: ['Go to Wapix home', 'Wapix home par jao', '返回 Wapix 首页'],
  goAdmin: ['Go to admin panel', 'Admin panel par jao', '前往管理面板'],
  // Errors
  errNetwork: ['Cannot reach Wapix right now. Check your internet connection and try again.', 'Abhi Wapix tak nahi pahunch pa rahe. Internet check karke phir try karo.', '暂时无法连接 Wapix。请检查网络连接后重试。'],
  errServer: ['Something went wrong on our side. Please try again.', 'Hamari taraf kuch galat ho gaya. Phir try karo.', '服务器出现问题，请重试。'],
  errGeneric: ['Something went wrong. Please try again.', 'Kuch galat ho gaya. Phir try karo.', '出现错误，请重试。'],
  errInvalidLogin: ['Email or password is wrong. Check and try again.', 'Email ya password galat hai. Check karke phir try karo.', '邮箱或密码错误，请检查后重试。'],
  errEmailExists: ['This email is already registered. Please login.', 'Ye email pehle se registered hai. Login karo.', '该邮箱已注册，请登录。'],
  errValidation: ['Some details are not correct. Check the form and try again.', 'Kuch detail sahi nahi hai. Form check karke phir try karo.', '填写内容有误，请检查后重试。'],
  errNotConnected: ['WhatsApp is not connected. Connect your number first, then send.', 'WhatsApp connect nahi hai. Pehle number connect karo, phir bhejo.', 'WhatsApp 尚未连接。请先连接号码，然后再发送。'],
  errPlanLimit: ['Monthly message limit finished. Upgrade your plan to send more.', 'Month ki message limit khatm ho gayi. Zyada bhejne ke liye plan upgrade karo.', '本月消息额度已用完。升级套餐可发送更多。'],
  errRateLimit: ['Too many tries. Wait a little and try again.', 'Bahut zyada try ho gaya. Thoda ruk kar phir try karo.', '尝试次数过多，请稍后再试。'],
  errDisabled: ['This account is disabled. Contact the WapiX team.', 'Ye account band hai. WapiX team se baat karo.', '此账户已被禁用，请联系 WapiX 团队。'],
  errPairing: ['Pairing code could not be created. Check the number with country code and try again.', 'Pairing code nahi bana. Country code ke saath number check karke phir try karo.', '无法创建配对码。请检查带国家代码的号码后重试。'],
  errAlreadyConnected: ['WhatsApp is already connected.', 'WhatsApp pehle se connect hai.', 'WhatsApp 已连接。'],
  errInvalidPhone: ['Enter a valid phone number with country code.', 'Country code ke saath sahi phone number dalo.', '请输入带国家代码的有效电话号码。'],
  errWebhookHttps: ['Webhook URL must start with https://', 'Webhook URL https:// se shuru hona chahiye', 'Webhook URL 必须以 https:// 开头'],
  errCopy: ['Copy failed — long-press the text and copy manually.', 'Copy nahi hua — text ko long-press karke khud copy karo.', '复制失败 — 请长按文本手动复制。'],
  errNotFound: ['Not found.', 'Nahi mila.', '未找到。'],
  errForbidden: ['You do not have permission for this.', 'Iske liye aapko permission nahi hai.', '您没有此操作的权限。'],
  copied: ['Copied', 'Copy ho gaya', '已复制'],
  errorCopied: ['Error copied', 'Error copy ho gaya', '错误已复制'],
};

const idx = (lang: Lang) => (lang === 'hi' ? 1 : lang === 'zh' ? 2 : 0);
export function tr(lang: Lang, key: string): string {
  return DICT[key]?.[idx(lang)] ?? DICT[key]?.[0] ?? key;
}

/** Map a backend/raw error message to the selected language. */
export function localizeError(raw: string | undefined | null, lang: Lang = getLang(), status?: number): string {
  const m = (raw ?? '').toLowerCase();
  const pick = (k: string) => tr(lang, k);
  if (!m) return pick('errGeneric');
  if (/invalid credentials|wrong password|email or password|invalid email or password/.test(m)) return pick('errInvalidLogin');
  if (/already registered|already exists|duplicate|unique/.test(m)) return pick('errEmailExists');
  if (/not connected|session is not connected|connect via|scan qr/.test(m)) return pick('errNotConnected');
  if (/already connected/.test(m)) return pick('errAlreadyConnected');
  if (/no saved whatsapp session|no saved session/.test(m)) return pick('errNoStoredSession');
  if (/plan limit|monthly.*limit|limit.*reached|quota/.test(m)) return pick('errPlanLimit');
  if (/too many|rate.?limit|429/.test(m) || status === 429) return pick('errRateLimit');
  if (/disabled/.test(m)) return pick('errDisabled');
  if (/pairing/.test(m)) return pick('errPairing');
  if (/invalid.*(phone|number|recipient|jid)|phone.*invalid/.test(m)) return pick('errInvalidPhone');
  if (/https/.test(m) && /webhook|url/.test(m)) return pick('errWebhookHttps');
  if (/cannot reach|network|failed to fetch/.test(m) || status === 0) return pick('errNetwork');
  if (/something went wrong on our side/.test(m) || (status !== undefined && status >= 500)) return pick('errServer');
  if (/invalid input|validation|required|must be/.test(m) || status === 400) return pick('errValidation');
  if (status === 403 || /forbidden|admin.*only|not allowed/.test(m)) return pick('errForbidden');
  if (status === 404 || /not found/.test(m)) return pick('errNotFound');
  if (lang === 'en') return raw as string;
  return `${pick('errGeneric')} (${raw})`;
}

interface LangCtx { lang: Lang; setLang: (l: Lang) => void; t: (key: string) => string }
const Ctx = createContext<LangCtx>({ lang: 'en', setLang: () => undefined, t: (k) => tr('en', k) });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => getLang());
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try { localStorage.setItem(LANG_KEY, l); } catch { /* ignore */ }
    document.documentElement.lang = l === 'zh' ? 'zh-CN' : l === 'hi' ? 'hi' : 'en';
  }, []);
  const value = useMemo<LangCtx>(() => ({ lang, setLang, t: (k) => tr(lang, k) }), [lang, setLang]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export const useLang = () => useContext(Ctx);

export function LanguageSelector({ compact }: { compact?: boolean }) {
  const { lang, setLang, t } = useLang();
  return (
    <Select<Lang> value={lang} onChange={setLang} aria-label={t('language')}
      style={{ width: compact ? 78 : 128, minHeight: 44 }}
      popupMatchSelectWidth={false}
      options={compact ? [
        { value: 'en', label: 'EN' },
        { value: 'hi', label: 'Hinglish' },
        { value: 'zh', label: '中文' },
      ] : [
        { value: 'en', label: 'English' },
        { value: 'hi', label: 'Hinglish' },
        { value: 'zh', label: '中文' },
      ]} />
  );
}
