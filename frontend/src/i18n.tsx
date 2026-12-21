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
  apiDocs: ['API Docs', 'API Docs', 'API 文档'],
  viewApiDocs: ['View API docs', 'API docs dekho', '查看 API 文档'],
  backHome: ['Back to home', 'Home par wapas', '返回首页'],
  docsLoading: ['Loading API docs…', 'API docs load ho raha hai…', '正在加载 API 文档…'],
  docsError: ['Could not load API docs', 'API docs load nahi hua', '无法加载 API 文档'],
  docsErrorSub: ['The API reference could not be loaded. Check your connection and try again.', 'API reference load nahi ho paya. Internet check karke phir try karo.', '无法加载 API 参考。请检查网络连接后重试。'],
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
  chipInstantSync: ['Instant Sync', 'Turant Sync', '即时同步'],
  chipSecured: ['Secured', 'Surakshit', '安全可靠'],
  chipLiveSeconds: ['Live in Seconds', 'Seconds mein Live', '几秒内上线'],
  termsTitle: ['Terms & Conditions', 'Terms & Conditions', '条款与条件'],
  privacyTitle: ['Privacy Policy', 'Privacy Policy', '隐私政策'],
  refundTitle: ['Refund Policy', 'Refund Policy', '退款政策'],
  legalLastUpdated: ['Last updated: 21 December 2026', 'Last updated: 21 December 2026', '最后更新：2026年12月21日'],
  legalEnglishPrevails: ['This page is provided in English. If any translation differs, the English version prevails.', 'Ye page English mein hai. Agar kisi translation mein farq ho, to English version hi maana jayega.', '本页面以英文提供。如译文有任何出入，以英文版本为准。'],
  agreePrefix: ['By signing up you agree to our', 'Sign up karke aap hamari', '注册即表示您同意我们的'],
  agreeAnd: ['and', 'aur', '和'],
  agreeSuffix: ['.', 'se sehmat hote hain.', '。'],
  developedBy: ['Developed by 88 Task Limited', 'Developed by 88 Task Limited', '由 88 Task Limited 开发'],
  apiCodeExample: ['API code example', 'API code example', 'API 代码示例'],
  copyCodeExample: ['Copy code example', 'Code example copy karo', '复制代码示例'],
  codeCopy: ['Copy', 'Copy', '复制'],
  codeCopied: ['Code copied', 'Code copy ho gaya', '代码已复制'],
  codeResponse: ['Response', 'Response', '响应'],
  seeResponse: ['See response', 'Response dekho', '查看响应'],
  hideResponse: ['Hide response', 'Response chhupao', '隐藏响应'],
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
  totalUsers: ['Total users', 'Kul users', '用户总数'],
  customersTenants: ['Customers (tenants)', 'Customers (tenants)', '客户（租户）'],
  activeSessions: ['Active WhatsApp sessions', 'Chalu WhatsApp sessions', '活跃的 WhatsApp 会话'],
  totalMessages: ['Total messages', 'Total messages', '消息总数'],
  disabledCustomers: ['Disabled customers', 'Band kiye customers', '已禁用的客户'],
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
  // Landing FAQ
  faq1q: ['What is Wapix?', 'Wapix kya hai?', 'Wapix 是什么？'],
  faq1a: ['Wapix is a WhatsApp gateway. You connect your own WhatsApp number by scanning a QR code, get an API key, and then your software can send messages and receive replies through a simple API.', 'Wapix ek WhatsApp gateway hai. Aap QR code scan karke apna WhatsApp number connect karte ho, API key milti hai, phir aapka software simple API se message bhej sakta hai aur replies le sakta hai.', 'Wapix 是一个 WhatsApp 网关。您扫描二维码连接自己的 WhatsApp 号码，获取 API 密钥，然后您的软件即可通过简单的 API 发送消息并接收回复。'],
  faq2q: ['Can I send messages to anyone?', 'Kya main kisi ko bhi message bhej sakta hoon?', '我可以给任何人发消息吗？'],
  faq2a: ['No — and you should not. Wapix is for opt-in messaging only: order updates, OTP-style alerts, appointment reminders, and replies to people who messaged you first or gave permission. Cold bulk / spam messaging is not allowed and can get your number banned by WhatsApp.', 'Nahi — aur bhejna bhi nahi chahiye. Wapix sirf permission wale message ke liye hai: order update, OTP jaise alert, appointment reminder, aur un logo ko reply jinhone pehle message kiya ya permission di. Bina permission bulk / spam message allowed nahi hai, isse WhatsApp aapka number ban kar sakta hai.', '不可以 — 也不应该这样做。Wapix 仅用于已授权的消息：订单更新、OTP 类提醒、预约提醒，以及回复先给您发消息或已授权的人。未经授权的群发/垃圾消息是不允许的，可能导致您的号码被 WhatsApp 封禁。'],
  faq3q: ['Will my number never get banned?', 'Kya mera number kabhi ban nahi hoga?', '我的号码永远不会被封吗？'],
  faq3a: ['Nobody can honestly promise that. Wapix uses rate limiting, warm-up, and health monitoring to reduce risk, but WhatsApp can still restrict numbers that break its rules. Send only to people who expect your message.', 'Sach mein iska vaada koi nahi kar sakta. Wapix rate limit, warm-up aur health monitoring se risk kam karta hai, lekin jo number WhatsApp ke rule todta hai, use WhatsApp phir bhi band kar sakta hai. Sirf unhi ko message karo jo aapke message ki ummeed karte hain.', '没有人能诚实地做出这种保证。Wapix 通过速率限制、预热和健康监控降低风险，但 WhatsApp 仍可能限制违反其规则的号码。请只向期待收到您消息的人发送。'],
  faq4q: ['How do replies work?', 'Replies kaise aate hain?', '回复是如何工作的？'],
  faq4a: ['Set a webhook URL in your dashboard. When a customer replies, Wapix sends a signed POST request to your server so your app can respond or save the conversation.', 'Dashboard mein webhook URL set karo. Jab customer reply karta hai, Wapix aapke server par signed POST request bhejta hai, taaki aapki app jawab de sake ya baat-cheet save kar sake.', '在控制台设置 Webhook URL。当客户回复时，Wapix 会向您的服务器发送带签名的 POST 请求，以便您的应用回复或保存对话。'],
  faq5q: ['How do I upgrade my plan?', 'Plan upgrade kaise karoon?', '如何升级套餐？'],
  faq5a: ['Online payments are coming soon. Until then, contact us and we will upgrade your account manually.', 'Online payment jald aa raha hai. Tab tak humse baat karo, hum aapka account manually upgrade kar denge.', '在线支付即将推出。在此之前，请联系我们，我们会人工为您升级账户。'],
  // Common / status
  wapixHome: ['Wapix home', 'Wapix home', 'Wapix 首页'],
  stConnected: ['Connected', 'Connected hai', '已连接'],
  stWaitingScan: ['Waiting for scan', 'Scan ka wait ho raha hai', '等待扫描'],
  stConnecting: ['Connecting…', 'Connect ho raha hai…', '连接中…'],
  stNotConnected: ['Not connected', 'Connect nahi hai', '未连接'],
  stQueued: ['Queued', 'Queue mein hai', '排队中'],
  stSending: ['Sending', 'Bhej raha hai', '发送中'],
  stSent: ['Sent', 'Bhej diya', '已发送'],
  stFailed: ['Failed', 'Fail ho gaya', '发送失败'],
  stBlocked: ['Blocked', 'Block ho gaya', '已拦截'],
  businessPlaceholder: ['My Shop', 'Meri Dukaan', '我的店铺'],
  // Dashboard overview
  viewPlans: ['View plans', 'Plans dekho', '查看套餐'],
  manageConnection: ['Manage connection', 'Connection manage karo', '管理连接'],
  connectYourNumber: ['Connect your number', 'Apna number connect karo', '连接您的号码'],
  qs1: ['Connect your WhatsApp number by scanning the QR code.', 'QR code scan karke apna WhatsApp number connect karo.', '扫描二维码连接您的 WhatsApp 号码。'],
  qs2: ['Create an API key and save it safely.', 'API key banao aur use safe rakh lo.', '创建 API 密钥并妥善保存。'],
  qs3: ['Send a test message to an opted-in number.', 'Permission wale number par test message bhejo.', '向已授权的号码发送测试消息。'],
  qs4: ['Set a webhook to receive customer replies.', 'Customer replies lene ke liye webhook set karo.', '设置 Webhook 以接收客户回复。'],
  // Connect page
  connectStartFailed: ['Could not start the WhatsApp connection yet. Wait a few seconds — this page keeps checking. If no QR appears, tap Connect again. If it keeps failing, contact Wapix support.', 'WhatsApp connection abhi shuru nahi ho paya. Kuch second ruko — ye page check karta rahega. QR na aaye to Connect phir dabao. Baar-baar fail ho to Wapix support se baat karo.', '暂时无法启动 WhatsApp 连接。请等几秒 — 本页面会持续检查。如果二维码没有出现，请再次点击连接。如果一直失败，请联系 Wapix 支持。'],
  pairNumberHint: ['Enter the number with country code, like 919999999999 (for India, start with 91).', 'Number country code ke saath dalo, jaise 919999999999 (India ke liye 91 se shuru).', '请输入带国家代码的号码，例如 919999999999（印度号码以 91 开头）。'],
  pairingCopied: ['Pairing code copied.', 'Pairing code copy ho gaya.', '配对码已复制。'],
  loggedOutMsg: ['Logged out. You will need to scan QR again.', 'Logout ho gaya. QR phir se scan karna hoga.', '已退出。您需要重新扫描二维码。'],
  disconnectedMsg: ['Disconnected.', 'Disconnect ho gaya.', '已断开连接。'],
  statusLabel: ['Status:', 'Status:', '状态：'],
  numberLabel: ['Number: {phone}', 'Number: {phone}', '号码：{phone}'],
  connectedAlert: ['Your WhatsApp number is connected. You can now send messages via API.', 'Aapka WhatsApp number connect hai. Ab aap API se message bhej sakte ho.', '您的 WhatsApp 号码已连接。现在可以通过 API 发送消息。'],
  logoutConfirm: ['Logout this number? QR scan will be needed again.', 'Is number ko logout karein? QR phir se scan karna hoga.', '退出此号码吗？之后需要重新扫描二维码。'],
  qrTab: ['QR Code', 'QR Code', '二维码'],
  pairingTab: ['Pairing Code', 'Pairing Code', '配对码'],
  qrHelp: ['Tap Connect, then on your phone open WhatsApp → Settings → Linked devices → Link a device, and scan the QR code.', 'Connect dabao, phir phone par WhatsApp → Settings → Linked devices → Link a device kholo, aur QR code scan karo.', '点击连接，然后在手机上打开 WhatsApp → 设置 → 已关联设备 → 关联设备，并扫描二维码。'],
  qrAlt: ['WhatsApp QR code', 'WhatsApp QR code', 'WhatsApp 二维码'],
  qrExpiresSoon: ['QR expires soon. This page refreshes automatically.', 'QR jald expire hoga. Ye page khud refresh hota hai.', '二维码即将过期。本页面会自动刷新。'],
  qrExpiresAt: ['QR expires soon ({date}). This page refreshes automatically.', 'QR jald expire hoga ({date}). Ye page khud refresh hota hai.', '二维码即将过期（{date}）。本页面会自动刷新。'],
  preparingQr: ['Preparing QR code...', 'QR code taiyaar ho raha hai...', '正在准备二维码...'],
  getNewQr: ['Get new QR code', 'Naya QR code lo', '获取新二维码'],
  pairingHelp: ['Cannot scan QR? Enter your WhatsApp number with country code and you will get an 8-digit code. Then on your phone open WhatsApp → Settings → Linked devices → Link a device → Link with phone number instead, and enter that code.', 'QR scan nahi kar sakte? Apna WhatsApp number country code ke saath dalo, ek 8-digit code milega. Phir phone par WhatsApp → Settings → Linked devices → Link a device → Link with phone number instead par woh code dal do.', '无法扫描二维码？输入带国家代码的 WhatsApp 号码，您将获得一个 8 位代码。然后在手机上打开 WhatsApp → 设置 → 已关联设备 → 关联设备 → 改用电话号码关联，并输入该代码。'],
  pairNumberAria: ['WhatsApp number with country code', 'Country code ke saath WhatsApp number', '带国家代码的 WhatsApp 号码'],
  exampleIndia: ['Example: if the India number is 9999999999, write 919999999999.', 'Example: India ka number 9999999999 hai to 919999999999 likho.', '例如：如果印度号码是 9999999999，请填写 919999999999。'],
  pairCodeHelp: ['Enter this code in WhatsApp. This page keeps checking — once linked, Connected will show above. If the code does not work, get a new code after 30 seconds.', 'Ye code WhatsApp mein dalo. Page khud check karta rahega — link hote hi upar Connected dikh jayega. Code kaam na kare to 30 second baad naya code lo.', '在 WhatsApp 中输入此代码。本页面会持续检查 — 关联成功后，上方会显示已连接。如果代码无效，请在 30 秒后获取新代码。'],
  copyCode: ['Copy code', 'Code copy karo', '复制代码'],
  // API keys
  apiKeyHelp1: ['Use a key in the', 'Wapix API call karte time', '调用 Wapix API 时，在'],
  apiKeyHelp2: ['header when calling the Wapix API. The full key is shown only once.', 'header mein key use karo. Poori key sirf ek baar dikhti hai.', '请求头中使用密钥。完整密钥只显示一次。'],
  keyNamePlaceholder: ['Key name, e.g. Website', 'Key ka naam, jaise Website', '密钥名称，例如 Website'],
  defaultKeyName: ['Default', 'Default', '默认'],
  noApiKeys: ['No API keys yet — create one above to start using the API.', 'Abhi koi API key nahi hai — API shuru karne ke liye upar ek banao.', '暂无 API 密钥 — 在上方创建一个即可开始使用 API。'],
  colName: ['Name', 'Naam', '名称'],
  colPrefix: ['Prefix', 'Prefix', '前缀'],
  colCreated: ['Created', 'Kab bana', '创建时间'],
  colLastUsed: ['Last used', 'Aakhri baar use', '最后使用'],
  colStatus: ['Status', 'Status', '状态'],
  colAction: ['Action', 'Action', '操作'],
  tagRevoked: ['revoked', 'band ki gayi', '已撤销'],
  tagActive: ['active', 'chal rahi hai', '有效'],
  revokeConfirmTitle: ['Revoke this key?', 'Ye key band karein?', '撤销此密钥吗？'],
  revokeConfirmBody: ['Apps using it will stop working immediately.', 'Ise use karne wali apps turant kaam band kar dengi.', '使用它的应用将立即停止工作。'],
  revoke: ['Revoke', 'Band karo', '撤销'],
  keyRevoked: ['Key revoked', 'Key band ho gayi', '密钥已撤销'],
  keyNotShownAgain: ['This key will not be shown again. Copy it and store it safely.', 'Ye key phir nahi dikhegi. Copy karke safe rakh lo.', '此密钥不会再次显示。请复制并妥善保存。'],
  apiKeyCopied: ['API key copied', 'API key copy ho gayi', 'API 密钥已复制'],
  iSavedIt: ['I have saved it', 'Maine save kar liya', '我已保存'],
  // Send message
  sendHelp1: ['Your WhatsApp number must be', 'Aapka WhatsApp number pehle', '您的 WhatsApp 号码必须先'],
  sendHelpConnected: ['connected', 'connect', '连接'],
  sendHelp2: ['first. Send only to people who opted in or messaged you first.', 'hona chahiye. Sirf unhi ko bhejo jinhone permission di hai ya pehle message kiya hai.', '。只向已授权或先给您发消息的人发送。'],
  connectNow: ['Connect now', 'Abhi connect karo', '立即连接'],
  viewMessages: ['View messages', 'Messages dekho', '查看消息'],
  messageQueued: ['Message queued (ID: {id}). Status will update in Messages.', 'Message queue mein chala gaya (ID: {id}). Status Messages mein update hoga.', '消息已排队（ID：{id}）。状态将在消息页面更新。'],
  notConnectedYet: ['Your WhatsApp number is not connected yet. Connect it first, then send.', 'Aapka WhatsApp number abhi connect nahi hai. Pehle connect karo, phir bhejo.', '您的 WhatsApp 号码尚未连接。请先连接，然后再发送。'],
  phoneWithCode: ['Phone number with country code', 'Country code ke saath phone number', '带国家代码的电话号码'],
  enterNumberExample: ['Enter number, e.g. 919999999999', 'Number dalo, jaise 919999999999', '请输入号码，例如 919999999999'],
  digitsOnlyExample: ['Digits only with country code, e.g. 919999999999', 'Sirf digit, country code ke saath, jaise 919999999999', '仅数字并带国家代码，例如 919999999999'],
  messageLabel: ['Message', 'Message', '消息内容'],
  writeMessage: ['Write a message', 'Message likho', '请填写消息'],
  messagePlaceholder: ['Hello! Your order is shipped.', 'Namaste! Aapka order bhej diya gaya hai.', '您好！您的订单已发货。'],
  confirmOptIn: ['Please confirm the recipient opted in', 'Confirm karo ki lene wale ne permission di hai', '请确认收件人已授权'],
  optedInCheckbox: ['This person opted in or messaged us first', 'Is vyakti ne permission di hai ya pehle humein message kiya hai', '此人已授权或先给我们发过消息'],
  // Messages
  allStatuses: ['All statuses', 'Saare status', '全部状态'],
  noStatusMessages: ['No {status} messages.', '{status} wala koi message nahi hai.', '没有{status}的消息。'],
  noMessagesYet: ['No messages yet. Send your first test message.', 'Abhi koi message nahi hai. Apna pehla test message bhejo.', '暂无消息。发送您的第一条测试消息吧。'],
  colTo: ['To', 'Kisko', '收件人'],
  colMessage: ['Message', 'Message', '消息'],
  colAttempts: ['Attempts', 'Kitni baar try', '尝试次数'],
  colError: ['Error', 'Error', '错误'],
  copyFullError: ['Copy full error', 'Poora error copy karo', '复制完整错误'],
  originalLabel: ['Original:', 'Original:', '原文：'],
  // Webhook
  webhookHelp1: ['When a customer replies on WhatsApp, Wapix sends a signed POST request to your URL. Verify the', 'Jab customer WhatsApp par reply karta hai, Wapix aapke URL par signed POST request bhejta hai. Apne server par', '当客户在 WhatsApp 上回复时，Wapix 会向您的 URL 发送带签名的 POST 请求。请在您的服务器上验证'],
  webhookHelp2: ['header on your server.', 'header check karo.', '请求头。'],
  webhookSavedSecret: ['Webhook saved. Save this secret now — it is shown only once:', 'Webhook save ho gaya. Ye secret abhi save kar lo — sirf ek baar dikhta hai:', 'Webhook 已保存。立即保存此密钥 — 它只显示一次：'],
  currentWebhook: ['Current webhook:', 'Abhi wala webhook:', '当前 Webhook：'],
  notSet: ['not set', 'set nahi hai', '未设置'],
  webhookUrlLabel: ['Webhook URL', 'Webhook URL', 'Webhook URL'],
  validHttpsUrl: ['Enter a valid https URL', 'Sahi https URL dalo', '请输入有效的 https URL'],
  secretLabel: ['Secret (optional — leave empty to auto-generate)', 'Secret (optional — khali chhodo to khud ban jayega)', '密钥（可选 — 留空则自动生成）'],
  secretPlaceholder: ['Auto-generated if empty', 'Khali chhoda to khud banega', '留空则自动生成'],
  deleteWebhookConfirm: ['Delete webhook? Replies will stop reaching your server.', 'Webhook delete karein? Replies aapke server tak aana band ho jayenge.', '删除 Webhook 吗？回复将不再发送到您的服务器。'],
  webhookDeleted: ['Webhook deleted', 'Webhook delete ho gaya', 'Webhook 已删除'],
  // Plans
  onPlan: ['You are on the {plan} plan: {used} / {limit} messages used this month.', 'Aap {plan} plan par ho: is month {used} / {limit} message use hue.', '您当前使用 {plan} 套餐：本月已使用 {used} / {limit} 条消息。'],
  upgradeComingSoonBtn: ['Upgrade — coming soon', 'Upgrade — jald aa raha hai', '升级 — 即将推出'],
  upgradeComingSoonMsg: ['Online payments are coming soon — contact the Wapix team to upgrade manually.', 'Online payment jald aa raha hai — manually upgrade ke liye Wapix team se baat karo.', '在线支付即将推出 — 请联系 Wapix 团队人工升级。'],
  paymentsNotIntegrated: ['Online payments are not integrated yet, so upgrades cannot be bought here. Contact the Wapix team to upgrade manually.', 'Online payment abhi judaa nahi hai, isliye upgrade yahan se nahi khareeda ja sakta. Manually upgrade ke liye Wapix team se baat karo.', '在线支付尚未接入，因此无法在此购买升级。请联系 Wapix 团队人工升级。'],
  // Admin customers
  customersHelp: ['Change a customer plan, or disable an account to block sending and WhatsApp connect.', 'Customer ka plan badlo, ya account band karke message bhejna aur WhatsApp connect rok do.', '更改客户套餐，或禁用账户以阻止发送消息和连接 WhatsApp。'],
  movedToPlan: ['{name} moved to {plan} plan', '{name} ab {plan} plan par hai', '{name} 已切换到 {plan} 套餐'],
  customerDisabledMsg: ['{name} disabled', '{name} band kar diya gaya', '{name} 已禁用'],
  customerEnabledMsg: ['{name} enabled', '{name} chalu kar diya gaya', '{name} 已启用'],
  searchBusinessEmail: ['Search business or email', 'Business ya email search karo', '搜索商家或邮箱'],
  noCustomersMatch: ['No customers match "{q}".', '"{q}" se koi customer nahi mila.', '没有与“{q}”匹配的客户。'],
  clearSearch: ['Clear search', 'Search saaf karo', '清除搜索'],
  colBusiness: ['Business', 'Business', '商家'],
  adminTag: ['admin', 'admin', '管理员'],
  colPlan: ['Plan', 'Plan', '套餐'],
  usageThisMonth: ['Usage this month', 'Is month ka use', '本月用量'],
  colJoined: ['Joined', 'Kab juda', '加入时间'],
  colDisabled: ['Disabled', 'Band hai?', '已禁用'],
  switchOff: ['off', 'band', '关'],
  switchOn: ['on', 'chalu', '开'],
  // Customer health
  healthHelp: ['Each customer WhatsApp status, ban risk, warm-up and rate usage. Use the 3-dot menu on each row to Pause/Resume and change the customer preset.', 'Har customer ka WhatsApp status, ban risk, warm-up aur rate usage. Har row ke 3-dot menu se Pause/Resume aur customer preset badal sakte ho.', '每位客户的 WhatsApp 状态、封号风险、预热和速率用量。通过每行的三点菜单可暂停/恢复并更改客户预设。'],
  pausedByAdmin: ['Paused by admin', 'Admin ne pause kiya', '管理员已暂停'],
  noLiveSession: ['No live session', 'Live session nahi hai', '无实时会话'],
  colCustomer: ['Customer', 'Customer', '客户'],
  colBanRisk: ['Ban risk', 'Ban risk', '封号风险'],
  scoreLabel: ['score {score}', 'score {score}', '分数 {score}'],
  colWarmUp: ['Warm-up', 'Warm-up', '预热'],
  warmUpDone: ['Completed', 'Poora ho gaya', '已完成'],
  warmUpProgress: ['Day {day}/{total} · today {sent}/{limit}', 'Din {day}/{total} · aaj {sent}/{limit}', '第 {day}/{total} 天 · 今日 {sent}/{limit}'],
  colRateUsage: ['Rate usage', 'Rate usage', '速率用量'],
  rateUsageText: ['{min}/{minLimit} min · {hour}/{hourLimit} hr · {day}/{dayLimit} day', '{min}/{minLimit} min · {hour}/{hourLimit} ghanta · {day}/{dayLimit} din', '{min}/{minLimit} 分钟 · {hour}/{hourLimit} 小时 · {day}/{dayLimit} 天'],
  colCustomerPreset: ['Customer preset', 'Customer preset', '客户预设'],
  globalSettings: ['Global settings', 'Global settings', '全局设置'],
  actionsFor: ['Actions for {name}', '{name} ke actions', '{name} 的操作'],
  resumeDone: ['{name} resumed', '{name} resume ho gaya', '{name} 已恢复'],
  pauseDone: ['{name} paused', '{name} pause ho gaya', '{name} 已暂停'],
  presetSetMsg: ['{name} will now use the {preset} preset (on next reconnect)', '{name} ab {preset} preset par chalega (naye reconnect par)', '{name} 将使用 {preset} 预设（下次重新连接时生效）'],
  presetGlobalMsg: ['{name} will now use global settings (on next reconnect)', '{name} ab global settings par chalega (naye reconnect par)', '{name} 将使用全局设置（下次重新连接时生效）'],
  customerPresetMenu: ['Customer preset (on next reconnect)', 'Customer preset (naye reconnect par)', '客户预设（下次重新连接时生效）'],
  presetConservative: ['Conservative', 'Conservative', '保守型'],
  presetModerate: ['Moderate', 'Moderate', '适中型'],
  presetAggressive: ['Aggressive', 'Aggressive', '激进型'],
  presetHighVolume: ['High-volume', 'High-volume', '高量型'],
  riskLow: ['low', 'low', '低'],
  riskMedium: ['medium', 'medium', '中'],
  riskHigh: ['high', 'high', '高'],
  riskCritical: ['critical', 'critical', '严重'],
  // Middleware control
  mwSaved: ['Middleware settings saved. They will apply on the next reconnect.', 'Middleware settings save ho gayi. Naye reconnect par lagegi.', '中间件设置已保存，将在下次重新连接时生效。'],
  mwReset: ['Default settings restored. They will apply on the next reconnect.', 'Default settings wapas aa gayi. Naye reconnect par lagegi.', '已恢复默认设置，将在下次重新连接时生效。'],
  presetValuePlaceholder: ['Preset value', 'Preset ka value', '预设值'],
  mwHelp: ['Change anti-ban middleware settings here. The middleware code does not change — only its supported settings are applied.', 'Anti-ban middleware ki setting yahan se badlo. Middleware ka code nahi badalta, sirf uski supported setting lagti hai.', '在此更改防封中间件设置。中间件代码不会改变 — 只应用其支持的设置。'],
  mwReconnectTitle: ['Settings apply on the next reconnect', 'Setting naye reconnect par lagegi', '设置将在下次重新连接时生效'],
  mwReconnectDesc: ['A customer who is connected now will get the new settings when they connect again. Pause/Resume applies immediately.', 'Jo customer abhi connected hai, uski setting tab badlegi jab woh dobara connect karega. Pause/Resume turant lagta hai.', '当前已连接的客户将在再次连接时获得新设置。暂停/恢复立即生效。'],
  choosePreset: ['Choose a preset', 'Preset chuno', '选择预设'],
  presetConservativeTitle: ['Conservative — safest', 'Conservative — sabse safe', '保守型 — 最安全'],
  presetConservativeText: ['Slow speed, long delays, 10-day warm-up. Best for new numbers, lowest ban risk.', 'Slow speed, lamba delay, 10 din warm-up. Naye number ke liye best, ban risk sabse kam.', '速度慢、延迟长、10 天预热。最适合新号码，封号风险最低。'],
  presetModerateTitle: ['Moderate — balanced (default)', 'Moderate — balanced (default)', '适中型 — 平衡（默认）'],
  presetModerateText: ['Not too slow, not too fast. Right for most customers.', 'Na zyada slow, na zyada tez. Zyadaatar customers ke liye sahi hai.', '不太慢，也不太快。适合大多数客户。'],
  presetAggressiveTitle: ['Aggressive — fast', 'Aggressive — tez', '激进型 — 快速'],
  presetAggressiveText: ['More messages, shorter delays. Use only on old, warmed-up numbers — risk increases.', 'Zyada message, kam delay. Purane, garam number par hi use karo, risk badhta hai.', '消息更多、延迟更短。仅用于已预热的旧号码 — 风险会增加。'],
  presetHighVolumeTitle: ['High-volume — fastest', 'High-volume — sabse tez', '高量型 — 最快'],
  presetHighVolumeText: ['For very high message volume. Highest ban risk — only on trusted numbers.', 'Bahut zyada message ke liye. Ban risk sabse zyada, sirf bharosemand number par.', '适用于非常高的消息量。封号风险最高 — 仅用于可信号码。'],
  presetNote: ['The preset decides delays and warm-up. The limits below are set separately and stay above the preset.', 'Preset delay aur warm-up tay karta hai. Neeche wali limit alag se set hoti hai, woh preset se upar rehti hai.', '预设决定延迟和预热。下方限制单独设置，并优先于预设。'],
  limitsDelayTitle: ['Message limits and delays', 'Message limit aur delay', '消息限制和延迟'],
  maxPerMinute: ['Max messages / minute', 'Max message / minute', '每分钟最多消息'],
  maxPerHour: ['Max messages / hour', 'Max message / hour', '每小时最多消息'],
  maxPerDay: ['Max messages / day', 'Max message / day', '每天最多消息'],
  minDelay: ['Min delay (ms)', 'Min delay (ms)', '最小延迟（毫秒）'],
  maxDelay: ['Max delay (ms)', 'Max delay (ms)', '最大延迟（毫秒）'],
  newChatDelay: ['Extra delay on new chat (ms)', 'Naye chat par extra delay (ms)', '新对话额外延迟（毫秒）'],
  identicalLimit: ['Identical message limit', 'Ek jaise message ki limit', '相同消息限制'],
  burstAllowance: ['Burst allowance', 'Burst allowance', '突发额度'],
  emptyPresetHint: ['Empty = preset value', 'Khali = preset ka value', '留空 = 预设值'],
  autoPauseLabel: ['Auto-pause on risk', 'Risk par auto-pause', '风险时自动暂停'],
  autoPauseLow: ['Pause at low risk (safest)', 'Low risk par hi rok do (sabse safe)', '低风险时暂停（最安全）'],
  autoPauseMedium: ['Pause at medium risk', 'Medium risk par rok do', '中风险时暂停'],
  autoPauseHigh: ['Pause at high risk (default)', 'High risk par rok do (default)', '高风险时暂停（默认）'],
  autoPauseCritical: ['Pause only at critical risk', 'Sirf critical risk par rok do', '仅严重风险时暂停'],
  warmUpSettingsTitle: ['Warm-up settings', 'Warm-up setting', '预热设置'],
  warmUpDays: ['Warm-up days', 'Warm-up din', '预热天数'],
  day1Limit: ['First day limit', 'Pehle din ki limit', '第一天限制'],
  growthFactor: ['Daily growth factor', 'Roz badhne ka factor', '每日增长系数'],
  groupMultiplier: ['Group message multiplier', 'Group message multiplier', '群组消息倍数'],
  featureOnOffTitle: ['Features on/off', 'Feature on/off', '功能开关'],
  legitimacyTitle: ['Typing-mistake feature', 'Typing-galti wala feature', '打字错误功能'],
  legitimacyHint: ['When ON, the middleware sometimes deliberately makes a typing mistake in a message and then sends a correction, so the message looks human. The customer text can change.', 'ON rehne par middleware kabhi-kabhi message mein jaan-bujh kar typing galti karke phir correction bhejta hai, taaki message insaan jaisa lage. Customer ka text badal sakta hai.', '开启后，中间件有时会故意在消息中制造打字错误，然后发送更正，使消息看起来像真人发送。客户文本可能会被改变。'],
  groupGuardTitle: ['Group guard', 'Group guard', '群组防护'],
  groupGuardHint: ['Rate-limits adding/removing group members and creating groups, so the number is not flagged.', 'Group mein member jodna/nikalna aur group banana rate-limit karta hai, taaki number flag na ho.', '限制添加/移除群成员和创建群组的速率，以免号码被标记。'],
  autoRespondTitle: ['Auto-respond', 'Auto-respond', '自动回复'],
  autoRespondHint: ['Tries to reply automatically based on the reply ratio. Off by default.', 'Jawab ka ratio dekh kar khud reply bhejne ki koshish karta hai. Default band hai.', '根据回复比例尝试自动回复。默认关闭。'],
  saveSettings: ['Save settings', 'Settings save karo', '保存设置'],
  resetDefault: ['Reset to default', 'Default par wapas', '恢复默认'],
  healthCardText: ['Every customer ban risk, warm-up and rate usage — open it from Customer Health in the admin sidebar.', 'Har customer ka ban risk, warm-up aur rate usage — admin sidebar mein Customer Health se kholo.', '每位客户的封号风险、预热和速率用量 — 从管理侧边栏的“客户健康”打开。'],
  openCustomerHealth: ['Open Customer Health', 'Customer Health kholo', '打开客户健康'],
};

const idx = (lang: Lang) => (lang === 'hi' ? 1 : lang === 'zh' ? 2 : 0);
export function tr(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  let s = DICT[key]?.[idx(lang)] ?? DICT[key]?.[0] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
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

interface LangCtx { lang: Lang; setLang: (l: Lang) => void; t: (key: string, vars?: Record<string, string | number>) => string }
const Ctx = createContext<LangCtx>({ lang: 'en', setLang: () => undefined, t: (k, vars) => tr('en', k, vars) });

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => getLang());
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try { localStorage.setItem(LANG_KEY, l); } catch { /* ignore */ }
    document.documentElement.lang = l === 'zh' ? 'zh-CN' : l === 'hi' ? 'hi' : 'en';
  }, []);
  const value = useMemo<LangCtx>(() => ({ lang, setLang, t: (k, vars) => tr(lang, k, vars) }), [lang, setLang]);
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
