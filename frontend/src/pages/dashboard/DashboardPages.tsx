import { CopyOutlined, DeleteOutlined, PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import {
  Alert, App, Button, Card, Checkbox, Col, Collapse, Empty, Form, Input, Modal, Popconfirm, Progress,
  Row, Segmented, Select, Space, Spin, Statistic, Switch, Table, Tabs, Tag, Typography,
} from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  api, type ApiKeyRow, type MessageRow, type OutgoingButton, type Plan, type Usage, type WaSession,
} from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { StatusTag, formatDate, planLabel } from '../../components/common';

const { Title, Paragraph, Text } = Typography;
import { localizeError, useLang } from '../../i18n';

function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await fn();
      if (seq.current === mine) { setData(res); setError(null); }
    } catch (err: any) { if (seq.current === mine) setError(err.message); }
    finally { if (seq.current === mine) setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { reload(); }, [reload]);
  return { data, error, loading, reload, setData };
}

export function OverviewPage() {
  const { t } = useLang();
  const { tenant } = useAuth();
  const usage = useLoad<Usage>(() => api.usage());
  const sessions = useLoad(() => api.listSessions());
  const percent = usage.data
    ? Math.min(100, Math.round((usage.data.usedThisMonth / Math.max(1, usage.data.monthlyLimit)) * 100))
    : 0;
  const connected = (sessions.data?.sessions ?? []).filter((x) => x.status === 'open').length;
  const totalSessions = sessions.data?.usage?.used ?? sessions.data?.sessions.length;
  const sessionLimit = sessions.data?.usage?.limit ?? usage.data?.sessions?.limit;
  return (
    <>
      <Title level={3}>{t('overview')}{tenant?.name ? ` — ${tenant.name}` : ''}</Title>
      {(usage.error || sessions.error) && (
        <Alert type="error" showIcon style={{ marginBottom: 16 }}
          message={usage.error ?? sessions.error}
          action={<Button size="small" style={{ minHeight: 44 }} onClick={() => { usage.reload(); sessions.reload(); }}>{t('retry')}</Button>} />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={12} lg={6}>
          <Card loading={usage.loading} style={{ height: '100%' }}>
            <Statistic title={t('currentPlan')} valueStyle={{ overflowWrap: 'anywhere' }} value={planLabel(usage.data?.plan)} />
            <Link to="/app/plans" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>{t('viewPlans')}</Link>
          </Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card loading={usage.loading} style={{ height: '100%' }}>
            <Statistic title={t('messagesThisMonth')} valueStyle={{ overflowWrap: 'anywhere' }}
              value={usage.data?.usedThisMonth ?? '—'}
              suffix={`/ ${usage.data?.monthlyLimit.toLocaleString('en-IN') ?? '—'}`} />
            <Progress percent={percent} size="small" />
          </Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card loading={usage.loading} style={{ height: '100%' }}>
            <Statistic title={t('remaining')} valueStyle={{ overflowWrap: 'anywhere' }} value={usage.data?.remaining ?? '—'} />
          </Card>
        </Col>
        <Col xs={12} lg={6}>
          <Card loading={sessions.loading} style={{ height: '100%' }}>
            <Statistic title={t('sessionsConnected')} valueStyle={{ overflowWrap: 'anywhere' }}
              value={sessions.data ? connected : '—'}
              suffix={sessions.data ? `/ ${totalSessions ?? '—'}` : undefined} />
            {sessionLimit !== undefined && (
              <Text type="secondary" style={{ display: 'block' }}>
                {t('sessionsUsage', { used: totalSessions ?? 0, limit: sessionLimit })}
              </Text>
            )}
            <Link to="/app/connect" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
              {connected > 0 ? t('manageSessions') : t('connectYourNumber')}
            </Link>
          </Card>
        </Col>
      </Row>
      <Card style={{ marginTop: 16 }} title={t('quickStart')}>
        <ol className="wapix-quickstart" style={{ marginBottom: 0, paddingLeft: 20, lineHeight: 2 }}>
          <li><Link to="/app/connect">{t('qs1')}</Link></li>
          <li><Link to="/app/api-keys">{t('qs2')}</Link></li>
          <li><Link to="/app/send">{t('qs3')}</Link></li>
          <li><Link to="/app/webhook">{t('qs4')}</Link></li>
        </ol>
      </Card>
    </>
  );
}

function SessionCard({ session, onUpdate, onReload, requestPoll }: {
  session: WaSession;
  onUpdate: (s: WaSession) => void;
  onReload: () => Promise<void>;
  requestPoll: (ms: number) => void;
}) {
  const { message, modal } = App.useApp();
  const { t } = useLang();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'qr' | 'pairing' | null>(
    session.status === 'qr' || session.status === 'connecting' ? 'qr' : null);
  const [pairPhone, setPairPhone] = useState('');
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairError, setPairError] = useState<string | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const name = session.name?.trim() || t('unnamedSession');
  const isOpen = session.status === 'open';

  // QR/connecting sessions show the QR panel without an extra tap.
  useEffect(() => {
    if ((session.status === 'qr' || session.status === 'connecting') && !panel) setPanel('qr');
    if (session.status === 'open') { setPanel(null); setPairCode(null); setCodeCopied(false); }
  }, [session.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key); setError(null);
    try { await fn(); } catch (err: any) { setError(err.message); }
    finally { setBusy(null); }
  };

  const connect = () => {
    setPanel('qr');
    return run('connect', async () => {
      const res = await api.connectSession(session.id);
      onUpdate(res);
      requestPoll(60000);
      if (res.status === 'closed' && !res.qrDataUrl) setError(t('connectStartFailed'));
    });
  };

  const restart = () => run('restart', async () => {
    const res = await api.restartSession(session.id);
    onUpdate(res);
    requestPoll(60000);
    message.success(t('sessionRestarting'));
  });

  const disconnect = (logout: boolean) => run(logout ? 'logout' : 'disconnect', async () => {
    await api.disconnectSession(session.id, logout);
    message.success(logout ? t('loggedOutMsg') : t('disconnectedMsg'));
    setPairCode(null); setCodeCopied(false); setPanel(null);
    await onReload();
  });

  // Copy the 8-char code without the dash so pasting into WhatsApp fills the boxes.
  const copyText = async (text: string): Promise<boolean> => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      const ok = !!document.execCommand?.('copy');
      ta.remove();
      return ok;
    }
  };

  const getPairingCode = async () => {
    if (busy) return;
    const digits = pairPhone.replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 15 || digits.startsWith('0')) {
      setPairError(t('pairNumberHint'));
      return;
    }
    setBusy('pairing'); setPairError(null); setPairCode(null); setCodeCopied(false);
    try {
      const res = await api.pairingCodeSession(session.id, digits);
      setPairCode(res.code);
      requestPoll(120000);
      // Best-effort auto-copy: the Get-code tap is the user gesture, but the
      // async fetch can lose it in some browsers, so only claim success when
      // the clipboard write actually succeeded. The green button below is
      // the reliable path.
      if (await copyText(res.code.replace(/-/g, ''))) {
        setCodeCopied(true);
        message.success(t('pairingCopied'));
      }
      await onReload();
    } catch (err: any) { setPairError(err.message); }
    finally { setBusy(null); }
  };

  const copyPairCode = async () => {
    if (!pairCode) return;
    if (await copyText(pairCode.replace(/-/g, ''))) {
      setCodeCopied(true);
      message.success(t('pairingCopied'));
    } else message.error(t('errCopyManual'));
  };

  const copyAndOpenWhatsApp = async () => {
    if (!pairCode) return;
    if (await copyText(pairCode.replace(/-/g, ''))) {
      setCodeCopied(true);
      message.success(t('pairingCopied'));
      // Plain Linked Devices link only — never put the code in the URL.
      window.location.href = 'https://wa.me/settings/linked_devices';
    } else {
      // Stay here so the user can copy the visible code manually first.
      message.error(t('errCopyManual'));
    }
  };

  const confirmDelete = () => {
    modal.confirm({
      title: t('deleteSessionTitle'),
      content: t('deleteSessionBody'),
      okText: t('delete'), cancelText: t('cancel'),
      okButtonProps: { danger: true, style: { minHeight: 44 } },
      cancelButtonProps: { style: { minHeight: 44 } },
      onOk: async () => {
        try {
          await api.deleteSession(session.id);
          message.success(t('sessionDeleted'));
          await onReload();
        } catch (err: any) { message.error(err.message); throw err; }
      },
    });
  };

  const btn = { minHeight: 44 } as const;

  return (
    <Card style={{ height: '100%' }} styles={{ body: { padding: 16 } }}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 160px', minWidth: 0 }}>
            <Text strong style={{ fontSize: 16, overflowWrap: 'anywhere', display: 'block' }}>{name}</Text>
            {session.phone && <Text style={{ overflowWrap: 'anywhere' }}>{t('numberLabel', { phone: session.phone })}</Text>}
          </div>
          <Space wrap size={4}>
            {session.isDefault && <Tag color="purple">{t('defaultBadge')}</Tag>}
            <StatusTag status={session.status} />
          </Space>
        </div>

        <Space wrap size={[4, 4]}>
          {session.externalId && (
            <Tag style={{ fontFamily: 'monospace', overflowWrap: 'anywhere', whiteSpace: 'normal', height: 'auto', paddingBlock: 2 }}>
              {session.externalId}
            </Tag>
          )}
          <Text type="secondary" style={{ fontSize: 13 }}>
            {session.lastConnectedAt
              ? t('lastConnected', { date: formatDate(session.lastConnectedAt) })
              : t('neverConnected')}
          </Text>
        </Space>

        {error && <Alert type="error" showIcon message={error} />}

        {isOpen && <Alert type="success" showIcon message={t('connectedAlert')} />}

        {!isOpen && session.canRestart && (
          <Alert type="info" showIcon message={t('restartSessionHint')}
            description={(
              <Button type="primary" icon={<ReloadOutlined />} loading={busy === 'restart'}
                style={{ ...btn, marginTop: 8 }} onClick={restart}>
                {busy === 'restart' ? t('restarting') : t('restartSession')}
              </Button>
            )} />
        )}

        {!isOpen && panel && (
          <Tabs className="wapix-session-tabs" activeKey={panel}
            onChange={(k) => setPanel(k as 'qr' | 'pairing')}
            items={[
              {
                key: 'qr', label: t('qrTab'),
                children: (
                  <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                    <Paragraph type="secondary" style={{ marginBottom: 0 }}>{t('qrHelp')}</Paragraph>
                    {session.qrDataUrl ? (
                      <div style={{ textAlign: 'center' }}>
                        <img src={session.qrDataUrl} alt={t('qrAlt')}
                          style={{ width: 240, maxWidth: '100%', height: 'auto', border: '1px solid #f0f0f0', borderRadius: 8 }} />
                        <Paragraph type="secondary" style={{ marginBottom: 0 }}>
                          {session.qrExpiresAt
                            ? t('qrExpiresAt', { date: formatDate(session.qrExpiresAt) })
                            : t('qrExpiresSoon')}
                        </Paragraph>
                      </div>
                    ) : session.status === 'connecting' || busy === 'connect' ? (
                      <div style={{ textAlign: 'center', padding: 24 }}><Spin tip={t('preparingQr')} /></div>
                    ) : null}
                  </Space>
                ),
              },
              {
                key: 'pairing', label: t('pairingTab'),
                children: (
                  <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                    <Paragraph type="secondary" style={{ marginBottom: 0 }}>{t('pairingHelp')}</Paragraph>
                    {pairError && <Alert type="error" showIcon message={pairError} />}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      <Input size="large" inputMode="tel" autoComplete="tel"
                        placeholder="919999999999" aria-label={t('pairNumberAria')}
                        value={pairPhone} onChange={(e) => setPairPhone(e.target.value)}
                        onPressEnter={getPairingCode}
                        style={{ flex: '1 1 180px', minWidth: 0, minHeight: 44, fontSize: 16 }} />
                      <Button type="primary" size="large" loading={busy === 'pairing'}
                        style={btn} onClick={getPairingCode}>
                        {t('getPairingCode')}
                      </Button>
                    </div>
                    <Text type="secondary">{t('exampleIndia')}</Text>
                    {pairCode && (
                      <div style={{ textAlign: 'center', padding: '16px 8px', border: '1px solid #f0f0f0', borderRadius: 8 }}>
                        <div style={{ fontSize: 36, fontWeight: 700, letterSpacing: 4, color: '#5b00e6', overflowWrap: 'anywhere' }}>
                          {pairCode}
                        </div>
                        {codeCopied && (
                          <Paragraph style={{ color: '#1c6b47', fontWeight: 600, marginBottom: 8 }}>
                            ✓ {t('codeAutoCopied')}
                          </Paragraph>
                        )}
                        <Button size="large" onClick={copyAndOpenWhatsApp}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10,
                            width: '100%', minHeight: 56, height: 'auto', padding: '12px',
                            background: '#00a651', borderColor: '#00a651', color: '#fff',
                            fontSize: 16, fontWeight: 700, borderRadius: 12, boxShadow: 'none',
                            whiteSpace: 'normal', overflowWrap: 'anywhere',
                          }}>
                          <CopyOutlined />
                          <span>{t('copyCodeOpenWhatsApp')}</span>
                        </Button>
                        <Paragraph style={{ textAlign: 'left', marginTop: 12, marginBottom: 4 }}>
                          {t('pairStepsAfterCopy')}
                        </Paragraph>
                        <Paragraph type="secondary" style={{ textAlign: 'left', marginBottom: 8 }}>
                          {t('pairNotificationAlt')}
                        </Paragraph>
                        <Paragraph type="secondary" style={{ marginBottom: 8 }}>{t('pairCodeHelp')}</Paragraph>
                        <Button icon={<CopyOutlined />} size="large" style={btn} onClick={copyPairCode}>
                          {t('copyCode')}
                        </Button>
                      </div>
                    )}
                  </Space>
                ),
              },
            ]} />
        )}

        <Space wrap>
          {!isOpen && (
            <>
              <Button type="primary" loading={busy === 'connect'} style={btn} onClick={connect}>
                {session.qrDataUrl ? t('getNewQr') : t('connectWhatsApp')}
              </Button>
              <Button style={btn} onClick={() => setPanel('pairing')}>{t('pairingTab')}</Button>
              {session.canRestart && (
                <Button icon={<ReloadOutlined />} loading={busy === 'restart'} style={btn} onClick={restart}>
                  {t('restartSession')}
                </Button>
              )}
            </>
          )}
          {(isOpen || session.status === 'qr' || session.status === 'connecting') && (
            <Button danger loading={busy === 'disconnect'} style={btn} onClick={() => disconnect(false)}>
              {t('disconnect')}
            </Button>
          )}
          {(isOpen || session.hasStoredSession) && (
            <Popconfirm title={t('logoutConfirm')} okText={t('logoutNumber')} cancelText={t('cancel')}
              placement="topRight" overlayStyle={{ maxWidth: 'calc(100vw - 32px)' }}
              okButtonProps={{ style: { minHeight: 44 } }} cancelButtonProps={{ style: { minHeight: 44 } }}
              onConfirm={() => disconnect(true)}>
              <Button danger type={isOpen ? 'primary' : 'default'} loading={busy === 'logout'} style={btn}>
                {t('logoutNumber')}
              </Button>
            </Popconfirm>
          )}
          <Button danger icon={<DeleteOutlined />} style={btn} onClick={confirmDelete}>
            {t('delete')}
          </Button>
        </Space>
      </Space>
    </Card>
  );
}

export function ConnectPage() {
  const { message } = App.useApp();
  const { t } = useLang();
  const [sessions, setSessions] = useState<WaSession[]>([]);
  const [usage, setUsage] = useState<{ used: number; limit: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pollUntil, setPollUntil] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addForm] = Form.useForm();

  const reloading = useRef(false);
  const reload = useCallback(async () => {
    if (reloading.current) return; // poll ticks must not pile up on a slow backend
    reloading.current = true;
    try {
      const res = await api.listSessions();
      setSessions(res.sessions ?? []);
      setUsage(res.usage ?? { used: (res.sessions ?? []).length, limit: 0 });
      setError(null);
    } catch (err: any) { setError(err.message); }
    finally { reloading.current = false; setLoading(false); }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  const needsPoll = sessions.some((s) => s.status === 'connecting' || s.status === 'qr')
    || Date.now() < pollUntil;
  useEffect(() => {
    if (!needsPoll) return undefined;
    const id = window.setInterval(reload, 3000);
    return () => window.clearInterval(id);
  }, [needsPoll, reload]);

  const requestPoll = useCallback((ms: number) => {
    setPollUntil((prev) => Math.max(prev, Date.now() + ms));
  }, []);

  const updateSession = useCallback((updated: WaSession) => {
    setSessions((prev) => prev.map((s) => (s.id === updated.id ? { ...s, ...updated } : s)));
  }, []);

  const atLimit = usage !== null && usage.limit > 0 && usage.used >= usage.limit;

  const submitAdd = async (values: { name?: string; externalId?: string }) => {
    if (addBusy) return;
    setAddBusy(true);
    try {
      await api.createSession(values.name?.trim() || undefined, values.externalId?.trim() || undefined);
      message.success(t('sessionAdded'));
      setAddOpen(false);
      addForm.resetFields();
      await reload();
    } catch (err: any) { message.error(err.message); }
    finally { setAddBusy(false); }
  };

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginBottom: 8 }}>
        <Title level={3} style={{ margin: 0, flex: '1 1 200px', minWidth: 0 }}>{t('whatsappSessions')}</Title>
        <Button icon={<ReloadOutlined />} loading={loading} style={{ minHeight: 44 }}
          onClick={() => { setLoading(true); reload(); }}>{t('refresh')}</Button>
        <Button type="primary" icon={<PlusOutlined />} disabled={atLimit || loading}
          style={{ minHeight: 44 }} onClick={() => setAddOpen(true)}>
          {t('addSession')}
        </Button>
      </div>
      <Paragraph type="secondary" style={{ marginBottom: 8 }}>{t('sessionsIntro')}</Paragraph>
      {usage && (
        <div style={{ marginBottom: 16, maxWidth: 480 }}>
          <Space wrap>
            <Text strong>{t('sessionsUsage', { used: usage.used, limit: usage.limit })}</Text>
            <Text type="secondary">{t('sessionsPlanLimit', { limit: usage.limit })}</Text>
          </Space>
          <Progress percent={usage.limit > 0 ? Math.min(100, Math.round((usage.used / usage.limit) * 100)) : 0}
            size="small" />
        </div>
      )}
      {atLimit && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          message={t('sessionLimitReached')}
          action={<Link to="/app/plans" style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>{t('viewPlansUpgrade')}</Link>} />
      )}
      {error && (
        <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
          action={<Button size="small" style={{ minHeight: 44 }} onClick={() => { setLoading(true); reload(); }}>{t('retry')}</Button>} />
      )}

      {loading && sessions.length === 0 ? (
        <div style={{ textAlign: 'center', padding: 48 }}><Spin size="large" /></div>
      ) : sessions.length === 0 && !error ? (
        <Card>
          <Empty description={(
            <Space direction="vertical" size={4}>
              <Text strong>{t('noSessions')}</Text>
              <Text type="secondary">{t('noSessionsHint')}</Text>
            </Space>
          )}>
            <Button type="primary" icon={<PlusOutlined />} disabled={atLimit}
              style={{ minHeight: 44 }} onClick={() => setAddOpen(true)}>
              {t('addFirstSession')}
            </Button>
          </Empty>
        </Card>
      ) : (
        <Row gutter={[16, 16]}>
          {sessions.map((session) => (
            <Col key={session.id} xs={24} lg={12}>
              <SessionCard session={session} onUpdate={updateSession}
                onReload={reload} requestPoll={requestPoll} />
            </Col>
          ))}
        </Row>
      )}

      <Modal open={addOpen} title={t('addSession')} footer={null}
        onCancel={() => { if (!addBusy) setAddOpen(false); }}
        closable={!addBusy} maskClosable={!addBusy} destroyOnClose
        style={{ maxWidth: 'calc(100vw - 32px)' }}>
        <Form form={addForm} layout="vertical" onFinish={submitAdd}>
          <Form.Item name="name" label={t('sessionName')} extra={t('sessionNameHelp')}
            rules={[{ max: 80, message: t('tooLong') }]}>
            <Input placeholder={t('sessionNamePlaceholder')} maxLength={80}
              style={{ minHeight: 44, fontSize: 16 }} />
          </Form.Item>
          <Form.Item name="externalId" label={t('externalIdLabel')} extra={t('externalIdHelp')}
            rules={[{ max: 128, message: t('tooLong') }]}>
            <Input placeholder={t('externalIdPlaceholder')} maxLength={128}
              style={{ minHeight: 44, fontSize: 16 }} />
          </Form.Item>
          <Space wrap style={{ marginTop: 8 }}>
            <Button type="primary" htmlType="submit" loading={addBusy} style={{ minHeight: 44 }}>
              {t('createSession')}
            </Button>
            <Button style={{ minHeight: 44 }} disabled={addBusy} onClick={() => setAddOpen(false)}>{t('cancel')}</Button>
          </Space>
        </Form>
      </Modal>
    </>
  );
}

export function ApiKeysPage() {
  const { message, modal } = App.useApp();
  const { t, lang } = useLang();
  const keys = useLoad<{ apiKeys: ApiKeyRow[] }>(() => api.listApiKeys());
  const [name, setName] = useState(() => t('defaultKeyName'));
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  // Untouched default name follows the selected language.
  useEffect(() => {
    setName((n) => (n === 'Default' || n === '默认' ? t('defaultKeyName') : n));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  const create = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await api.createApiKey(name.trim() || t('defaultKeyName'));
      setNewKey(res.apiKey);
      await keys.reload();
    } catch (err: any) { message.error(err.message); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Title level={3}>{t('apiKeys')}</Title>
      <Paragraph type="secondary">
        {t('apiKeyHelp1')} <Text code>x-api-key</Text> {t('apiKeyHelp2')}
      </Paragraph>
      {keys.error && <Alert type="error" showIcon message={keys.error} style={{ marginBottom: 16 }}
        action={<Button size="small" style={{ minHeight: 44 }} onClick={keys.reload}>{t('retry')}</Button>} />}
      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Input value={name} onChange={(e) => setName(e.target.value)}
            onPressEnter={create}
            placeholder={t('keyNamePlaceholder')} maxLength={80}
            style={{ flex: '1 1 220px', maxWidth: 360, minHeight: 44, fontSize: 16 }} />
          <Button type="primary" loading={busy} style={{ minHeight: 44 }} onClick={create}>{t('createApiKey')}</Button>
        </div>
      </Card>
      <Table rowKey="id" loading={keys.loading} dataSource={keys.data?.apiKeys ?? []}
        pagination={false} scroll={{ x: 760 }}
        locale={{ emptyText: <Empty description={t('noApiKeys')} /> }}
        columns={[
          { title: t('colName'), dataIndex: 'name', width: 220, ellipsis: true },
          { title: t('colPrefix'), dataIndex: 'prefix', width: 120,
            render: (v: string) => <Text code style={{ whiteSpace: 'nowrap' }}>{v}…</Text> },
          { title: t('colCreated'), dataIndex: 'created_at', width: 180, responsive: ['md'], render: formatDate },
          { title: t('colLastUsed'), dataIndex: 'last_used_at', width: 180, render: formatDate },
          { title: t('colStatus'), dataIndex: 'revoked_at', width: 100,
            render: (v: string | null) => v ? <Tag color="red">{t('tagRevoked')}</Tag> : <Tag color="green">{t('tagActive')}</Tag> },
          { title: t('colAction'), width: 110, render: (_: unknown, row: ApiKeyRow) => row.revoked_at ? null : (
            <Button danger size="small" style={{ minHeight: 44, minWidth: 44 }} icon={<DeleteOutlined />} onClick={() => {
              modal.confirm({
                title: t('revokeConfirmTitle'),
                content: t('revokeConfirmBody'),
                okText: t('revoke'), cancelText: t('cancel'),
                okButtonProps: { danger: true, style: { minHeight: 44 } },
                cancelButtonProps: { style: { minHeight: 44 } },
                onOk: async () => {
                  try { await api.revokeApiKey(row.id); message.success(t('keyRevoked')); await keys.reload(); }
                  catch (err: any) { message.error(err.message); throw err; }
                },
              });
            }}>{t('revoke')}</Button>
          ) },
        ]} />
      <Modal open={Boolean(newKey)} title={t('saveApiKey')} footer={null}
        closable={false} maskClosable={false}>
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          message={t('keyNotShownAgain')} />
        <Space.Compact style={{ width: '100%' }}>
          <Input readOnly value={newKey ?? ''} style={{ minHeight: 44, fontSize: 16 }} onFocus={(e) => e.target.select()} />
          <Button icon={<CopyOutlined />} style={{ minHeight: 44 }} onClick={async (e) => {
            try {
              if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
              await navigator.clipboard.writeText(newKey ?? '');
              message.success(t('apiKeyCopied'));
            } catch {
              const input = (e.currentTarget as HTMLElement)
                .closest('.ant-space-compact')?.querySelector('input');
              input?.focus(); input?.select();
              const ok = document.execCommand?.('copy');
              if (ok) message.success(t('apiKeyCopied'));
              else message.error(t('errCopy'));
            }
          }}>{t('copy')}</Button>
        </Space.Compact>
        <Button type="primary" block style={{ marginTop: 16, minHeight: 44 }} onClick={() => setNewKey(null)}>
          {t('iSavedIt')}
        </Button>
      </Modal>
    </>
  );
}

export function SendMessagePage() {
  const { t } = useLang();
  const [form] = Form.useForm();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notConnected, setNotConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const sessions = useLoad(() => api.listSessions());
  const list = sessions.data?.sessions ?? [];
  const openSessions = list.filter((x) => x.status === 'open');
  const msgType = Form.useWatch('msgType', form) ?? 'text';
  const previewText = Form.useWatch('text', form) as string | undefined;
  const previewImage = Form.useWatch('imageUrl', form) as string | undefined;
  const [previewImgBroken, setPreviewImgBroken] = useState(false);
  type BtnDraft = { type: OutgoingButton['type']; text: string; value: string };
  const [btnDrafts, setBtnDrafts] = useState<BtnDraft[]>([{ type: 'url', text: '', value: '' }]);
  const optOuts = useLoad(() => api.optOuts());
  // STOP/START auto-reply switch: default ON, last choice remembered.
  const [stopAutoReply, setStopAutoReply] = useState<boolean>(() => {
    try { return localStorage.getItem('wapix_stop_auto_reply') !== '0'; }
    catch { return true; }
  });
  const setBtn = (i: number, patch: Partial<BtnDraft>) =>
    setBtnDrafts((prev) => prev.map((b, j) => (j === i ? { ...b, ...patch } : b)));
  const replyMixed = btnDrafts.some((b) => b.type === 'reply')
    && btnDrafts.some((b) => b.type !== 'reply');
  const buildButtons = (): OutgoingButton[] | null => {
    const out: OutgoingButton[] = [];
    for (const b of btnDrafts) {
      const text = b.text.trim(); const value = b.value.trim();
      if (!text || !value) return null;
      if (b.type === 'url') out.push({ type: 'url', text, url: value });
      else if (b.type === 'reply') out.push({ type: 'reply', text, id: value });
      else if (b.type === 'copy') out.push({ type: 'copy', text, copyCode: value });
      else out.push({ type: 'call', text, phone: value.replace(/\D/g, '') });
    }
    return out.length ? out : null;
  };

  // Preselect the default session if connected, else the first connected one.
  useEffect(() => {
    if (!sessions.data) return;
    const preferred = openSessions.find((x) => x.isDefault) ?? openSessions[0];
    if (preferred && !form.getFieldValue('sessionId')) {
      form.setFieldsValue({ sessionId: preferred.id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.data]);

  const sessionLabel = (x: WaSession) => {
    const name = x.name?.trim() || t('unnamedSession');
    const parts = [name];
    if (x.phone) parts.push(x.phone);
    if (x.externalId) parts.push(x.externalId);
    if (x.status !== 'open') parts.push(`(${t('sessionNotConnectedHint')})`);
    return parts.join(' · ');
  };

  return (
    <>
      <Title level={3}>{t('sendTest')}</Title>
      <Paragraph type="secondary">
        {t('sendHelp1')} <Link to="/app/connect">{t('sendHelpConnected')}</Link> {t('sendHelp2')}
      </Paragraph>
      {sessions.error && (
        <Alert type="error" showIcon message={sessions.error} style={{ marginBottom: 16 }}
          action={<Button size="small" style={{ minHeight: 44 }} onClick={sessions.reload}>{t('retry')}</Button>} />
      )}
      {sessions.data && openSessions.length === 0 && (
        <Alert type="warning" showIcon message={t('noConnectedSession')} style={{ marginBottom: 16 }}
          action={<Link to="/app/connect">{t('connectNow')}</Link>} />
      )}
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={notConnected ? <Link to="/app/connect">{t('connectNow')}</Link> : undefined} />}
      {result && (
        <Alert type="success" showIcon style={{ marginBottom: 16 }} message={result}
          action={<Link to="/app/messages">{t('viewMessages')}</Link>} />
      )}
      <Card style={{ maxWidth: 640 }}>
        <Form form={form} layout="vertical" initialValues={{ msgType: 'text' }} onFinish={async (values) => {
          if (busy) return;
          const chosen = list.find((x) => x.id === values.sessionId);
          if (!chosen || chosen.status !== 'open') {
            setResult(null); setNotConnected(true); setError(t('notConnectedYet'));
            sessions.reload();
            return;
          }
          setBusy(true); setError(null); setResult(null); setNotConnected(false);
          try {
            let buttons: OutgoingButton[] | undefined;
            let list: any;
            if (values.msgType === 'button') {
              if (replyMixed) { setBusy(false); setError(t('replyMixWarning')); return; }
              buttons = buildButtons() ?? undefined;
              if (!buttons) { setBusy(false); setError(t('fillAllButtons')); return; }
            }
            if (values.msgType === 'list') {
              const rows = String(values.listRows ?? '').split('\n')
                .map((line: string) => line.trim()).filter(Boolean)
                .map((line: string) => {
                  const [id, title, description] = line.split('|').map((x) => x.trim());
                  return { id, title, ...(description ? { description } : {}) };
                })
                .filter((r: any) => r.id && r.title);
              if (!values.listButtonText?.trim() || !rows.length) {
                setBusy(false); setError(t('fillList')); return;
              }
              list = { buttonText: values.listButtonText.trim(), sections: [{ rows }] };
            }
            const res = await api.sendMessage(
              values.to.replace(/\D/g, ''), values.text.trim(), values.sessionId,
              {
                imageUrl: values.msgType !== 'text' ? values.imageUrl?.trim() || undefined : undefined,
                buttons, list, stopAutoReply,
              },
            );
            setResult(t('messageQueued', { id: res.messageId }));
          } catch (err: any) {
            if (err.status === 409) {
              setNotConnected(true);
              setError(t('notConnectedYet'));
            } else setError(err.message);
          }
          finally { setBusy(false); }
        }}>
          <Form.Item name="sessionId" label={t('sendFromSession')}
            rules={[{ required: true, message: t('pleaseSelectSession') }]}>
            <Select size="large" loading={sessions.loading} placeholder={t('selectSession')}
              style={{ minHeight: 44 }} popupMatchSelectWidth={false}
              options={list.map((x) => ({
                value: x.id, label: sessionLabel(x), disabled: x.status !== 'open',
              }))} />
          </Form.Item>
          <Form.Item name="to" label={t('phoneWithCode')}
            rules={[
              { required: true, message: t('enterNumberExample') },
              { pattern: /^\+?[1-9][0-9]{9,14}$/, message: t('digitsOnlyExample') },
            ]}>
            <Input placeholder="919999999999" inputMode="tel" autoComplete="tel" style={{ minHeight: 44, fontSize: 16 }} />
          </Form.Item>
          <Form.Item name="msgType">
            <Segmented block size="large" style={{ fontSize: 13 }} options={[
              { value: 'text', label: t('msgTypeText') },
              { value: 'image', label: t('msgTypeImage') },
              { value: 'button', label: t('msgTypeButton') },
              { value: 'list', label: t('msgTypeList') },
            ]} />
          </Form.Item>
          {(msgType === 'button' || msgType === 'list') && (
            <Alert type="warning" showIcon message={t('experimentalButtonWarning')}
              style={{ marginBottom: 16 }} />
          )}
          {msgType !== 'text' && (
            <Form.Item name="imageUrl" label={t('imageUrlLabel')}
              rules={[
                { required: msgType === 'image', message: t('enterImageUrl') },
                { pattern: /^https:\/\/\S+$/, message: t('validHttpsUrl') },
              ]}>
              <Input placeholder="https://example.com/offer.jpg" inputMode="url"
                onChange={() => setPreviewImgBroken(false)}
                style={{ minHeight: 44, fontSize: 16 }} />
            </Form.Item>
          )}
          <Form.Item name="text" label={t('messageLabel')}
            rules={[{ required: true, whitespace: true, message: t('writeMessage') }, { max: 4096, message: t('tooLong') }]}>
            <Input.TextArea rows={4} maxLength={4096} showCount placeholder={t('messagePlaceholder')} />
          </Form.Item>
          {msgType === 'button' && (
            <div style={{ marginBottom: 16 }}>
              <Space wrap style={{ marginBottom: 8 }}>
                <Button style={{ minHeight: 44 }} onClick={() => setBtnDrafts([
                  { type: 'reply', text: 'Yes', value: 'YES' },
                  { type: 'reply', text: 'Stop', value: 'STOP' },
                ])}>{t('yesStopPreset')}</Button>
                <Button style={{ minHeight: 44 }} disabled={btnDrafts.length >= 3}
                  onClick={() => setBtnDrafts((prev) => [...prev, { type: 'url', text: '', value: '' }])}>
                  + {t('addButton')} ({btnDrafts.length}/3)
                </Button>
              </Space>
              {replyMixed && <Alert type="error" showIcon message={t('replyMixWarning')} style={{ marginBottom: 8 }} />}
              {btnDrafts.map((b, i) => (
                <Card key={i} size="small" style={{ marginBottom: 8 }}>
                  <Select value={b.type} size="large" style={{ width: '100%', minHeight: 44, marginBottom: 8 }}
                    onChange={(type) => setBtn(i, { type, value: '' })}
                    options={[
                      { value: 'url', label: t('btnTypeLink') },
                      { value: 'reply', label: t('btnTypeReply') },
                      { value: 'copy', label: t('btnTypeCopy') },
                      { value: 'call', label: t('btnTypeCall') },
                    ]} />
                  <Input value={b.text} maxLength={20} showCount placeholder={t('buttonTextLabel')}
                    onChange={(e) => setBtn(i, { text: e.target.value })}
                    style={{ minHeight: 44, fontSize: 16, marginBottom: 8 }} />
                  <Input value={b.value}
                    placeholder={b.type === 'url' ? t('buttonUrlLabel')
                      : b.type === 'reply' ? t('btnReplyId')
                      : b.type === 'copy' ? t('btnCopyCode') : t('btnCallPhone')}
                    inputMode={b.type === 'url' ? 'url' : b.type === 'call' ? 'tel' : 'text'}
                    onChange={(e) => setBtn(i, { value: e.target.value })}
                    style={{ minHeight: 44, fontSize: 16 }} />
                  {btnDrafts.length > 1 && (
                    <Button danger type="text" style={{ minHeight: 44, marginTop: 4 }}
                      onClick={() => setBtnDrafts((prev) => prev.filter((_, j) => j !== i))}>
                      {t('removeButton')}
                    </Button>
                  )}
                </Card>
              ))}
            </div>
          )}
          {msgType === 'list' && (
            <>
              <Form.Item name="listButtonText" label={t('listButtonText')}
                rules={[{ required: true, whitespace: true, message: t('fillList') }, { max: 20, message: t('tooLong') }]}>
                <Input maxLength={20} showCount placeholder="Choose" style={{ minHeight: 44, fontSize: 16 }} />
              </Form.Item>
              <Form.Item name="listRows" label={t('listRowsLabel')} help={t('listRowsHelp')}
                rules={[{ required: true, whitespace: true, message: t('fillList') }]}>
                <Input.TextArea rows={4} placeholder={'size_s | Small | For one person\nsize_l | Large | For family'} />
              </Form.Item>
            </>
          )}
          {msgType !== 'text' && (
            <div style={{ marginBottom: 16 }}>
              <Text type="secondary">{t('previewLabel')}</Text>
              <div style={{
                marginTop: 8, maxWidth: 320, background: '#dcf8c6', borderRadius: 12,
                padding: 8, boxShadow: '0 1px 2px rgba(0,0,0,0.15)',
              }}>
                {previewImage && /^https:\/\/\S+$/.test(previewImage.trim()) && !previewImgBroken ? (
                  <img src={previewImage.trim()} alt="" key={previewImage.trim()}
                    onError={() => setPreviewImgBroken(true)}
                    style={{ width: '100%', borderRadius: 8, display: 'block' }} />
                ) : (
                  <div style={{
                    height: 140, borderRadius: 8, background: '#cfe8bd',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    color: '#4a6b3a', fontSize: 32,
                  }}>🖼</div>
                )}
                <div style={{ padding: '8px 4px 4px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {previewText?.trim() || t('messagePlaceholder')}
                </div>
                {msgType === 'button' && btnDrafts.map((b, i) => (
                  <div key={i} style={{
                    marginTop: 8, borderTop: '1px solid rgba(0,0,0,0.12)',
                    paddingTop: 10, paddingBottom: 4, textAlign: 'center',
                    color: '#027eb5', fontWeight: 600, overflowWrap: 'anywhere',
                  }}>
                    {b.type === 'url' ? '🔗' : b.type === 'reply' ? '↩' : b.type === 'copy' ? '📋' : '📞'}{' '}
                    {b.text.trim() || 'Button'}
                  </div>
                ))}
                {msgType === 'list' && (
                  <div style={{
                    marginTop: 8, borderTop: '1px solid rgba(0,0,0,0.12)',
                    paddingTop: 10, paddingBottom: 4, textAlign: 'center',
                    color: '#027eb5', fontWeight: 600,
                  }}>☰ {form.getFieldValue('listButtonText') || 'Choose'}</div>
                )}
              </div>
            </div>
          )}
          <div style={{ marginBottom: 16 }}>
            <Space align="center" wrap>
              <Switch checked={stopAutoReply} aria-label={t('stopAutoReplyLabel')}
                style={{ minWidth: 52, height: 32 }}
                onChange={(checked) => {
                  setStopAutoReply(checked);
                  try { localStorage.setItem('wapix_stop_auto_reply', checked ? '1' : '0'); }
                  catch { /* private mode */ }
                }} />
              <Text strong>{t('stopAutoReplyLabel')}</Text>
            </Space>
            <div><Text type="secondary">{t('stopAutoReplyHelp')}</Text></div>
          </div>
          <Form.Item name="optIn" valuePropName="checked"
            rules={[{ validator: (_r, v) => v ? Promise.resolve()
              : Promise.reject(new Error(t('confirmOptIn'))) }]}>
            <Checkbox>{t('optedInCheckbox')}</Checkbox>
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy}
            disabled={sessions.data !== null && openSessions.length === 0}
            style={{ minHeight: 44 }}>{t('sendMessage')}</Button>
        </Form>
      </Card>
      <Collapse style={{ maxWidth: 640, marginTop: 16 }} items={[{
        key: 'optouts',
        label: `${t('optOutsTitle')} (${optOuts.data?.optOuts.length ?? 0})`,
        children: (
          <>
            <Paragraph type="secondary">{t('optOutsHelp')}</Paragraph>
            {(optOuts.data?.optOuts ?? []).length === 0
              ? <Text type="secondary">{t('noOptOuts')}</Text>
              : (optOuts.data?.optOuts ?? []).map((o) => (
                <div key={o.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <Text>{o.phone}</Text>
                  <Button danger type="text" style={{ minHeight: 44 }} onClick={async () => {
                    await api.removeOptOut(o.phone).catch(() => undefined);
                    optOuts.reload();
                  }}>{t('removeButton')}</Button>
                </div>
              ))}
          </>
        ),
      }]} />
    </>
  );
}

export function MessagesPage() {
  const { message } = App.useApp();
  const { t, lang } = useLang();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [status, setStatus] = useState<string | undefined>(undefined);
  const [data, setData] = useState<{ messages: MessageRow[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await api.messages(pageSize, (page - 1) * pageSize, status);
      if (seq.current !== mine) return;
      setData({ messages: res.messages, total: res.pagination.total });
      setError(null);
    } catch (err: any) { if (seq.current === mine) setError(err.message); }
    finally { if (seq.current === mine) setLoading(false); }
  }, [page, pageSize, status]);

  useEffect(() => { reload(); }, [reload]);

  return (
    <>
      <Title level={3}>{t('messages')}</Title>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }}
        action={<Button size="small" style={{ minHeight: 44 }} onClick={reload}>{t('retry')}</Button>} />}
      <Space style={{ marginBottom: 16 }} wrap>
        <Select allowClear placeholder={t('allStatuses')} style={{ width: 180, minHeight: 44 }} value={status}
          onChange={(v) => { setStatus(v); setPage(1); }}
          options={['queued', 'sending', 'sent', 'failed', 'blocked']
            .map((s) => ({ value: s, label: t({ queued: 'stQueued', sending: 'stSending', sent: 'stSent', failed: 'stFailed', blocked: 'stBlocked' }[s] ?? s) }))} />
        <Button icon={<ReloadOutlined />} style={{ minHeight: 44 }} onClick={reload}>{t('refresh')}</Button>
      </Space>
      <Table rowKey="id" loading={loading} dataSource={data?.messages ?? []} scroll={{ x: 980 }}
        locale={{ emptyText: (
          <Empty description={status
            ? t('noStatusMessages', { status: t({ queued: 'stQueued', sending: 'stSending', sent: 'stSent', failed: 'stFailed', blocked: 'stBlocked' }[status] ?? status) })
            : t('noMessagesYet')}>
            {!status && <Link to="/app/send"><Button type="primary" style={{ minHeight: 44 }}>{t('sendTest')}</Button></Link>}
          </Empty>
        ) }}
        pagination={{
          current: page, pageSize, total: data?.total ?? 0, showSizeChanger: true,
          responsive: true,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); },
        }}
        columns={[
          { title: t('colTo'), dataIndex: 'recipient', width: 150 },
          { title: t('colSession'), width: 180, render: (_: unknown, row: MessageRow) => {
            const label = row.session_name || row.session_external_id;
            if (!label && !row.session_id) return <Text type="secondary">—</Text>;
            return (
              <Space direction="vertical" size={0}>
                <Text style={{ overflowWrap: 'anywhere' }}>{label ?? '—'}</Text>
                {row.session_name && row.session_external_id && (
                  <Text type="secondary" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                    {row.session_external_id}
                  </Text>
                )}
              </Space>
            );
          } },
          { title: t('colMessage'), dataIndex: 'text', width: 320, ellipsis: true },
          { title: t('colStatus'), dataIndex: 'status', width: 110,
            render: (v: string) => <StatusTag status={v} /> },
          { title: t('colAttempts'), dataIndex: 'attempts', width: 90, responsive: ['md'] },
          { title: t('colError'), dataIndex: 'error', width: 300,
            render: (v: string | null) => v ? (
              <Space direction="vertical" size={4} style={{ width: '100%' }}>
                <span style={{ whiteSpace: 'normal', wordBreak: 'break-word' }}>{localizeError(v, lang)}</span>
                <Button size="small" icon={<CopyOutlined />}
                  style={{ minHeight: 44, minWidth: 44 }}
                  aria-label={t('copyFullError')}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(`${localizeError(v, lang)}\n\n${t('originalLabel')} ${v}`);
                      message.success(t('errorCopied'));
                    } catch {
                      // Clipboard blocked (insecure context/permission): select
                      // the text in a prompt-free way via a temporary textarea.
                      const ta = document.createElement('textarea');
                      ta.value = `${localizeError(v, lang)}\n\n${t('originalLabel')} ${v}`; ta.style.position = 'fixed'; ta.style.opacity = '0';
                      document.body.appendChild(ta); ta.select();
                      const ok = document.execCommand?.('copy');
                      ta.remove();
                      if (ok) message.success(t('errorCopied'));
                      else message.error(t('errCopy'));
                    }
                  }}>
                  {t('copyError')}
                </Button>
              </Space>
            ) : '—' },
          { title: t('colCreated'), dataIndex: 'created_at', width: 180, responsive: ['md'], render: formatDate },
        ]} />
    </>
  );
}

export function WebhookPage() {
  const { message } = App.useApp();
  const { t } = useLang();
  const { tenant, refresh } = useAuth();
  const [busy, setBusy] = useState(false);
  const [savedSecret, setSavedSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoReply = useLoad(() => api.autoReplySettings());
  const [replyForm] = Form.useForm();
  useEffect(() => {
    if (autoReply.data) {
      replyForm.setFieldsValue({
        stopReplyText: autoReply.data.stopReplyText ?? '',
        startReplyText: autoReply.data.startReplyText ?? '',
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReply.data]);

  return (
    <>
      <Title level={3}>{t('webhook')}</Title>
      <Paragraph type="secondary">
        {t('webhookHelp1')} <Text code style={{ whiteSpace: 'nowrap' }}>x-gateway-signature</Text>{' '}
        (<Text code style={{ whiteSpace: 'nowrap' }}>sha256=HMAC_SHA256(secret, raw body)</Text>) {t('webhookHelp2')}
      </Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
      {savedSecret && (
        <Alert type="success" showIcon style={{ marginBottom: 16 }}
          message={t('webhookSavedSecret')}
          description={<Text code copyable style={{ wordBreak: 'break-all' }}>{savedSecret}</Text>} />
      )}
      <Card style={{ maxWidth: 640 }}>
        <Paragraph>
          {t('currentWebhook')} {tenant?.webhook_url
            ? <Text code style={{ wordBreak: 'break-all' }}>{tenant.webhook_url}</Text>
            : <Text type="secondary">{t('notSet')}</Text>}
        </Paragraph>
        <Form layout="vertical" onFinish={async (values) => {
          if (busy) return;
          setBusy(true); setError(null); setSavedSecret(null);
          try {
            const res = await api.saveWebhook(values.url.trim(), values.secret?.trim() || undefined);
            setSavedSecret(res.webhookSecret);
            await refresh();
          } catch (err: any) { setError(err.message); }
          finally { setBusy(false); }
        }}>
          <Form.Item name="url" label={t('webhookUrlLabel')}
            rules={[
              { required: true, type: 'url', message: t('validHttpsUrl') },
              { pattern: /^https:\/\//, message: t('errWebhookHttps') },
            ]}>
            <Input placeholder="https://your-app.example.com/webhook" style={{ minHeight: 44, fontSize: 16 }} />
          </Form.Item>
          <Form.Item name="secret" label={t('secretLabel')}>
            <Input.Password placeholder={t('secretPlaceholder')} style={{ minHeight: 44 }} />
          </Form.Item>
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={busy} style={{ minHeight: 44 }}>{t('saveWebhook')}</Button>
            {tenant?.webhook_url && (
              <Popconfirm title={t('deleteWebhookConfirm')} okText={t('delete')} cancelText={t('cancel')}
                placement="topRight" overlayStyle={{ maxWidth: 'calc(100vw - 32px)' }}
                okButtonProps={{ style: { minHeight: 44 } }} cancelButtonProps={{ style: { minHeight: 44 } }}
                onConfirm={async () => {
                  try {
                    await api.deleteWebhook();
                    message.success(t('webhookDeleted'));
                    setSavedSecret(null);
                    await refresh();
                  } catch (err: any) { message.error(err.message); }
                }}>
                <Button danger style={{ minHeight: 44 }}>{t('delete')}</Button>
              </Popconfirm>
            )}
          </Space>
        </Form>
      </Card>
      <Card style={{ maxWidth: 640, marginTop: 16 }} title={t('webhookEventsTitle')}>
        <Paragraph type="secondary" style={{ marginBottom: 0 }}>{t('webhookEventsHelp')}</Paragraph>
      </Card>
      <Collapse style={{ maxWidth: 640, marginTop: 16 }} items={[{
        key: 'autoreply',
        label: t('autoReplyTextsTitle'),
        children: (
          <>
            <Paragraph type="secondary">{t('autoReplyTextsHelp')}</Paragraph>
            <Form form={replyForm} layout="vertical" onFinish={async (values) => {
              try {
                await api.saveAutoReplySettings(
                  values.stopReplyText?.trim() || null,
                  values.startReplyText?.trim() || null,
                );
                message.success(t('autoReplySaved'));
                autoReply.reload();
              } catch (err: any) { message.error(err.message); }
            }}>
              <Form.Item name="stopReplyText" label={t('stopReplyTextLabel')}
                rules={[{ max: 500, message: t('tooLong') }]}>
                <Input.TextArea rows={2} maxLength={500} showCount
                  placeholder={autoReply.data?.defaults?.stopReplyText} />
              </Form.Item>
              <Form.Item name="startReplyText" label={t('startReplyTextLabel')}
                rules={[{ max: 500, message: t('tooLong') }]}>
                <Input.TextArea rows={2} maxLength={500} showCount
                  placeholder={autoReply.data?.defaults?.startReplyText} />
              </Form.Item>
              <Button type="primary" htmlType="submit" style={{ minHeight: 44 }}>
                {t('save')}
              </Button>
            </Form>
          </>
        ),
      }]} />
    </>
  );
}

export function PlansPage() {
  const { message } = App.useApp();
  const { t } = useLang();
  const plans = useLoad<{ plans: Plan[] }>(() => api.plans());
  const usage = useLoad<Usage>(() => api.usage());
  const numbersLabel = (count?: number) => (count === undefined ? null
    : count === 1 ? t('whatsappNumberOne') : t('whatsappNumbers', { count }));
  return (
    <>
      <Title level={3}>{t('plans')}</Title>
      {(plans.error || usage.error) && (
        <Alert type="error" showIcon message={plans.error ?? usage.error} style={{ marginBottom: 16 }}
          action={<Button size="small" style={{ minHeight: 44 }} onClick={() => { plans.reload(); usage.reload(); }}>{t('retry')}</Button>} />
      )}
      {usage.data && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }}
          message={t('onPlan', { plan: planLabel(usage.data.plan), used: usage.data.usedThisMonth.toLocaleString('en-IN'), limit: usage.data.monthlyLimit.toLocaleString('en-IN') })}
          description={usage.data.sessions
            ? t('sessionsUsage', { used: usage.data.sessions.used, limit: usage.data.sessions.limit })
            : undefined} />
      )}
      {plans.loading && !plans.data && (
        <div style={{ textAlign: 'center', padding: 32 }}><Spin /></div>
      )}
      <Row gutter={[16, 16]}>
        {(plans.data?.plans ?? []).map((plan) => {
          const current = usage.data?.plan === plan.id;
          const isCustom = Boolean(plan.is_custom) || plan.id === 'custom';
          // On the custom plan, show the tenant's effective limits from usage.
          const msgLimit = isCustom && current && usage.data
            ? usage.data.monthlyLimit : plan.monthly_message_limit;
          const sessionLimit = isCustom && current && usage.data?.sessions
            ? usage.data.sessions.limit : plan.max_sessions;
          return (
            <Col key={plan.id} xs={24} sm={12} xl={6}>
              <Card loading={plans.loading} style={{
                height: '100%', borderColor: current ? '#5b00e6' : undefined,
                borderWidth: current ? 2 : 1,
              }}>
                <Space wrap>
                  <Title level={4} style={{ margin: 0 }}>{plan.name}</Title>
                  {current && <Tag color="purple">{t('currentPlan')}</Tag>}
                </Space>
                <Title level={2} style={{ margin: '12px 0' }}>
                  {isCustom ? t('customPlanPrice')
                    : plan.price_inr === 0 ? '₹0' : `₹${plan.price_inr.toLocaleString('en-IN')}`}
                  {!isCustom && <Text type="secondary" style={{ fontSize: 14 }}> {t('perMonth')}</Text>}
                </Title>
                {isCustom ? (
                  <>
                    <Paragraph style={{ marginBottom: 4 }}>{t('customFeatureSessions')}</Paragraph>
                    <Paragraph style={{ marginBottom: 4 }}>{t('customFeatureMessages')}</Paragraph>
                    <Paragraph>{t('customFeatureSupport')}</Paragraph>
                    {current && (
                      <Paragraph>
                        {msgLimit.toLocaleString('en-IN')} {t('messagesMonth')}
                        {numbersLabel(sessionLimit) ? ` · ${numbersLabel(sessionLimit)}` : ''}
                      </Paragraph>
                    )}
                    <Paragraph type="secondary">{t('customPlanNote')}</Paragraph>
                  </>
                ) : (
                  <>
                    <Paragraph style={{ marginBottom: 4 }}>
                      {msgLimit.toLocaleString('en-IN')} {t('messagesMonth')}
                    </Paragraph>
                    {numbersLabel(sessionLimit) && (
                      <Paragraph>{numbersLabel(sessionLimit)}</Paragraph>
                    )}
                  </>
                )}
                {current ? (
                  <Button block disabled style={{ minHeight: 44 }}>{t('yourPlan')}</Button>
                ) : isCustom ? (
                  <Button block type="primary" href="mailto:88task@win777.sbs" style={{ minHeight: 44 }}>
                    {t('talkToUs')}
                  </Button>
                ) : (
                  <Button block type="primary" style={{ minHeight: 44 }} onClick={() =>
                    message.info(t('upgradeComingSoonMsg'))}>
                    {t('upgradeComingSoonBtn')}
                  </Button>
                )}
              </Card>
            </Col>
          );
        })}
      </Row>
      {!plans.error && (
        <Paragraph type="secondary" style={{ marginTop: 16 }}>
          {t('paymentsNotIntegrated')}
        </Paragraph>
      )}
    </>
  );
}
