import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookOpen,
  Bot,
  Check,
  ClipboardCopy,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  KeyRound,
  Lock,
  LogIn,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { usePreferencesActions } from '../context/PreferencesContext';
import type {
  AIEndpointSpec,
  AIPlaygroundResponse,
  AITokenRecord,
  SessionInfo,
  StateResponse,
} from '../types/api';
import { fmtRelativeTime } from '../utils/format';
import { safeExternalUrl } from '../utils/url';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeaderCard,
  QueryErrorPanel,
  SectionHeader,
  SegmentedControl,
  SelectPopover,
  Skeleton,
} from '../components/ui/Primitives';

type AiTab = 'guide' | 'tokens' | 'docs' | 'playground';
type ClientPreset = 'mcp' | 'chatgpt' | 'chat_prompt' | 'curl';
type DocsViewMode = 'rest' | 'mcp';

const AI_TABS: AiTab[] = ['guide', 'tokens', 'docs', 'playground'];

const EXPIRY_OPTIONS = [
  { value: '0', label: '永不过期' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天（推荐）' },
  { value: '365', label: '1 年' },
];

export const AiConnectPage: React.FC<{
  session?: SessionInfo;
  state?: StateResponse;
  isDemo: boolean;
}> = ({ isDemo }) => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { toast, confirm } = usePreferencesActions();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawTab = searchParams.get('tab') as AiTab | null;
  const tab: AiTab = rawTab && AI_TABS.includes(rawTab) ? rawTab : 'guide';
  const setTab = (next: AiTab) => {
    const p = new URLSearchParams(searchParams);
    if (next === 'guide') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };

  const {
    data: overview,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['ai-overview', isDemo ? 'demo' : 'owner'],
    queryFn: () => api.aiOverview(),
    staleTime: 20_000,
  });

  // Token creation state
  const [tokenName, setTokenName] = useState('');
  const [expiryDays, setExpiryDays] = useState('90');
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState('');
  const [freshToken, setFreshToken] = useState<{ token: AITokenRecord; plaintext: string } | null>(null);

  // Guide preset state
  const [clientPreset, setClientPreset] = useState<ClientPreset>('mcp');
  const [copiedKey, setCopiedKey] = useState('');
  const copiedTimerRef = useRef<number | null>(null);
  const [copyingMd, setCopyingMd] = useState(false);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  // Docs view state
  const [docsMode, setDocsMode] = useState<DocsViewMode>('rest');

  // Playground state
  const [selectedTool, setSelectedTool] = useState('get_full_portfolio_snapshot');
  const [pgSymbol, setPgSymbol] = useState('');
  const autoSeededSymbolRef = useRef(false);
  const [pgBroker, setPgBroker] = useState('');
  const [pgSortBy, setPgSortBy] = useState('weight');
  const [pgMethod, setPgMethod] = useState('hifo');
  const [pgIncludeLots, setPgIncludeLots] = useState(false);
  const [pgDays, setPgDays] = useState('90');
  const [pgRunning, setPgRunning] = useState(false);
  const [pgResult, setPgResult] = useState<AIPlaygroundResponse | null>(null);
  const [pgView, setPgView] = useState<'json' | 'markdown'>('json');

  const baseUrl = useMemo(() => {
    if (overview?.base_url) return overview.base_url;
    if (typeof window !== 'undefined' && window.location.origin) return window.location.origin;
    return 'https://folio.example.com';
  }, [overview?.base_url]);

  const mcpUrl = overview?.mcp_url || `${baseUrl}/mcp`;
  const llmsUrl = overview?.llms_txt_url || `${baseUrl}/llms.txt`;
  const openapiUrl = overview?.openapi_url || `${baseUrl}/api/ai/v1/openapi.json`;
  const snapshotUrl = `${baseUrl}/api/ai/v1/snapshot`;

  const displayToken = freshToken?.plaintext || '<请填入你的只读密钥 flk_ro_...>';

  const copyText = async (text: string, label: string, key?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`已复制：${label}`, 'success');
      if (key) {
        setCopiedKey(key);
        if (copiedTimerRef.current !== null) {
          window.clearTimeout(copiedTimerRef.current);
        }
        copiedTimerRef.current = window.setTimeout(() => {
          copiedTimerRef.current = null;
          setCopiedKey((prev) => (prev === key ? '' : prev));
        }, 1800);
      }
    } catch {
      toast('剪贴板写入受限，请手动选中复制', 'warning');
    }
  };

  const handleCopyMarkdownPortfolio = async () => {
    setCopyingMd(true);
    try {
      const res = await api.aiMarkdownSnapshot(false);
      await copyText(res.markdown, '实时持仓 Markdown 报告（可直接粘贴进任意 AI 对话框）', 'md-snap');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '获取持仓报告失败', 'danger');
    } finally {
      setCopyingMd(false);
    }
  };

  const handleCreateToken = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isDemo) {
      toast('访客演示模式不可创建密钥，请先登录管理员账号', 'info');
      return;
    }
    setCreating(true);
    try {
      const label = tokenName.trim() || '我的 AI 助手';
      const days = Number(expiryDays) || 0;
      const res = await api.aiCreateToken(label, days);
      setFreshToken({ token: res.token, plaintext: res.plaintext_token });
      setTokenName('');
      await qc.invalidateQueries({ queryKey: ['ai-overview'] });
      toast('只读 AI 密钥已创建！请立即复制保存，并已自动填入接入模板', 'success');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '创建 AI 密钥失败', 'danger');
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeToken = async (tok: AITokenRecord) => {
    const ok = await confirm({
      title: '吊销只读 AI 密钥',
      message: `确认立即吊销「${tok.name}」(${tok.token_prefix})？吊销后使用该密钥的 AI 助手将立刻失去访问权限。`,
      confirmLabel: '确认吊销',
      danger: true,
    });
    if (!ok) return;
    setRevokingId(tok.id);
    try {
      await api.aiRevokeToken(tok.id);
      if (freshToken?.token.id === tok.id) {
        setFreshToken(null);
      }
      await qc.invalidateQueries({ queryKey: ['ai-overview'] });
      toast(`已吊销密钥「${tok.name}」`, 'warning');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '吊销失败', 'danger');
    } finally {
      setRevokingId('');
    }
  };

  const handleSelectTool = (nextTool: string) => {
    setSelectedTool(nextTool);
    if (nextTool === 'get_symbol_research') {
      if (!pgSymbol.trim()) {
        autoSeededSymbolRef.current = true;
        setPgSymbol('NVDA');
      }
    } else if (autoSeededSymbolRef.current) {
      autoSeededSymbolRef.current = false;
      setPgSymbol('');
    }
  };

  const runPlayground = async (toolOverride?: string, symbolOverride?: string) => {
    const tool = toolOverride || selectedTool;
    const symRaw = symbolOverride !== undefined ? symbolOverride : pgSymbol;
    const sym = symRaw.trim().toUpperCase();
    const args: Record<string, unknown> = {};
    if (tool === 'get_full_portfolio_snapshot') {
      args.include_tax_lots = pgIncludeLots;
    } else if (tool === 'get_holdings') {
      if (sym) args.symbol = sym;
      if (pgBroker.trim()) args.broker = pgBroker.trim();
      if (pgSortBy) args.sort_by = pgSortBy;
      args.include_tax_lots = pgIncludeLots;
    } else if (tool === 'get_symbol_research') {
      args.symbol = sym || 'NVDA';
    } else if (tool === 'get_tax_lots_and_wash_sale') {
      args.method = pgMethod || 'hifo';
      if (sym) args.symbol = sym;
    } else if (tool === 'get_dividends_and_ledger') {
      if (sym) args.symbol = sym;
      args.days = Math.max(1, Math.min(730, Number(pgDays) || 90));
      args.limit = 30;
    }

    setPgRunning(true);
    try {
      const res = await api.aiPlayground(tool, args);
      setPgResult(res);
      setPgView(res.markdown ? 'markdown' : 'json');
    } catch (err) {
      toast(err instanceof ApiError ? err.message : '在线试调失败', 'danger');
    } finally {
      setPgRunning(false);
    }
  };

  const jumpToPlayground = (ep: AIEndpointSpec) => {
    const nextSymbol =
      ep.tool_name === 'get_symbol_research'
        ? pgSymbol.trim() || 'NVDA'
        : autoSeededSymbolRef.current
        ? ''
        : pgSymbol;
    setSelectedTool(ep.tool_name);
    if (ep.tool_name === 'get_symbol_research' && !pgSymbol.trim()) {
      autoSeededSymbolRef.current = true;
      setPgSymbol('NVDA');
    } else if (ep.tool_name !== 'get_symbol_research' && autoSeededSymbolRef.current) {
      autoSeededSymbolRef.current = false;
      setPgSymbol('');
    }
    setTab('playground');
    void runPlayground(ep.tool_name, nextSymbol);
  };

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'folio-portfolio': {
              type: 'http',
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${displayToken}`,
              },
            },
          },
        },
        null,
        2
      ),
    [mcpUrl, displayToken]
  );

  const chatPromptSnippet = useMemo(
    () =>
      [
        '你现在可以访问我的美股资产只读接口（Folio Workstation），请先阅读接口说明文档，再帮我分析我的美股持仓：',
        `- AI 接口总说明书（llms.txt）：${llmsUrl}`,
        `- OpenAPI 3.1 规范：${openapiUrl}`,
        `- MCP 服务地址（Streamable HTTP）：${mcpUrl}`,
        `- 一键获取全量持仓快照：GET ${snapshotUrl}`,
        `- 精简 Markdown 持仓表：GET ${snapshotUrl}?format=markdown`,
        `- 鉴权请求头：Authorization: Bearer ${displayToken}`,
        '',
        '请帮我查看最新全部持仓、今日盈亏、行业集中度、ETF 费率与潜在风险，并用中文通俗总结。',
      ].join('\n'),
    [llmsUrl, openapiUrl, mcpUrl, snapshotUrl, displayToken]
  );

  const curlSnippet = useMemo(
    () =>
      [
        '# 1. 获取全量持仓与资产完整快照（JSON）',
        `curl -s -H "Authorization: Bearer ${displayToken}" "${snapshotUrl}"`,
        '',
        '# 2. 获取适合大模型直读的 Markdown 持仓表',
        `curl -s -H "Authorization: Bearer ${displayToken}" "${snapshotUrl}?format=markdown"`,
        '',
        '# 3. 查询单只个股/ETF 投研与 SEC 公告',
        `curl -s -H "Authorization: Bearer ${displayToken}" "${baseUrl}/api/ai/v1/research/NVDA"`,
        '',
        '# 4. 通过 MCP 协议列出全部 8 个 AI 工具',
        `curl -s -X POST "${mcpUrl}" \\`,
        `  -H "Authorization: Bearer ${displayToken}" \\`,
        '  -H "Content-Type: application/json" \\',
        `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
      ].join('\n'),
    [displayToken, snapshotUrl, baseUrl, mcpUrl]
  );

  const endpoints = overview?.endpoints ?? [];
  const mcpTools = overview?.mcp_tools ?? [];
  const tokens = overview?.tokens ?? [];
  const activeTokens = tokens.filter((t) => t.active);
  const serviceReady = Boolean(overview?.enabled);

  return (
    <div className="space-y-4 pb-12" data-testid="ai-connect-page">
      <PageHeaderCard<AiTab>
        title="AI 开放接口与 MCP 中心"
        subtitle="把你的实时美股持仓、盈亏、ETF 穿透与税批数据安全接入任意 AI 助手 —— 支持 MCP、OpenAPI 与一键复制"
        badge={
          <Badge tone={isDemo ? 'info' : serviceReady ? 'success' : 'warning'} dot>
            {isDemo ? '演示文档预览' : serviceReady ? '只读 AI 接口已就绪' : '创建密钥后立即启用'}
          </Badge>
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              loading={copyingMd}
              onClick={() => void handleCopyMarkdownPortfolio()}
              data-testid="copy-portfolio-md-btn"
            >
              {copiedKey === 'md-snap' ? <Check className="h-3.5 w-3.5" /> : <ClipboardCopy className="h-3.5 w-3.5" />}
              一键复制持仓发给任意 AI
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const safe = safeExternalUrl(llmsUrl);
                if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
              }}
            >
              <FileText className="h-3.5 w-3.5" /> 查看 llms.txt
              <ExternalLink className="h-3 w-3 opacity-70" />
            </Button>
          </div>
        }
        metrics={[
          {
            label: '权限范围',
            value: '严格只读',
            tone: 'accent',
          },
          {
            label: '活跃密钥',
            value: isDemo
              ? '演示模式'
              : `${overview?.active_token_count ?? 0}${overview?.static_token_configured ? ' + 配置静态' : ''}`,
          },
          {
            label: '开放能力',
            value: `${endpoints.length || 8} 接口 · ${mcpTools.length || 8} MCP`,
          },
          {
            label: '自动发现文档',
            value: 'llms.txt / OpenAPI 3.1',
          },
        ]}
        activeTab={tab}
        onTabChange={setTab}
        tabAriaLabel="AI 开放接口分组"
        tabs={[
          { value: 'guide', label: '零门槛接入', icon: <Sparkles className="h-3.5 w-3.5" /> },
          {
            value: 'tokens',
            label: '访问密钥',
            icon: <KeyRound className="h-3.5 w-3.5" />,
            badge: !isDemo && activeTokens.length > 0 ? String(activeTokens.length) : undefined,
            badgeTone: 'accent',
          },
          { value: 'docs', label: '接口与 MCP 手册', icon: <BookOpen className="h-3.5 w-3.5" /> },
          { value: 'playground', label: '在线试调', icon: <Play className="h-3.5 w-3.5" /> },
        ]}
      />

      <div className="space-y-4">
        {isLoading && !overview && (
          <div className="space-y-4">
            <Skeleton className="h-32 w-full rounded-2xl" />
            <Skeleton className="h-56 w-full rounded-2xl" />
          </div>
        )}

        {isError && !overview && (
          <QueryErrorPanel
            title="加载 AI 开放接口信息失败"
            error={error}
            onRetry={() => void refetch()}
          />
        )}

        {/* Freshly Created Plaintext Token Banner (visible across tabs until dismissed) */}
        {freshToken && (
          <div
            role="region"
            aria-label="新建只读 AI 密钥"
            data-testid="fresh-ai-token-banner"
            className="rounded-2xl p-4 sm:p-5 space-y-3"
            style={{
              backgroundColor: 'var(--status-warning-soft)',
              boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--status-warning) 40%, transparent)',
            }}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" style={{ color: 'var(--status-warning)' }} />
              <div className="space-y-1 text-xs min-w-0 flex-1">
                <div className="font-semibold text-[13.5px]" style={{ color: 'var(--text)' }}>
                  只读密钥「{freshToken.token.name}」已生成（明文仅展示这一次，请立即复制保存）
                </div>
                <p style={{ color: 'var(--text-secondary)' }}>
                  下方的 MCP 配置、AI 说明书和 curl 示例已自动帮你填好这把密钥，可以直接复制去粘贴使用；关闭本提示后服务器不再保存明文，如忘记只需新建一把或吊销旧密钥。
                </p>
              </div>
            </div>
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <code
                className="mono flex-1 rounded-xl px-3.5 py-2.5 text-[12.5px] font-semibold break-all select-all"
                style={{ backgroundColor: 'var(--surface)', color: 'var(--text)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
              >
                {freshToken.plaintext}
              </code>
              <div className="flex items-center gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => void copyText(freshToken.plaintext, '只读 AI 密钥', 'fresh-tok')}
                >
                  {copiedKey === 'fresh-tok' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  复制密钥
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setFreshToken(null)}>
                  我已保存，关闭
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== Tab 1: Zero-Friction Guide ==================== */}
        {tab === 'guide' && overview && (
          <div className="space-y-6">
            {/* Safety Promise + Quick Copy Portfolio Banner */}
            <div className="hero-surface p-4 sm:p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  <span
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <Bot className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <div className="text-[15.5px] font-semibold tracking-tight">
                      不懂技术也能 1 分钟让 AI 读懂你的美股持仓
                    </div>
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      如果只是临时想问 <strong>DeepSeek / ChatGPT / Kimi / 豆包 / Claude</strong>「我现在的持仓怎么优化」，最简单的方法就是直接点右侧按钮，一键复制最新持仓报告粘贴到聊天框；如果想让 AI <strong>随时自动联网读取最新持仓</strong>，跟着下面 2 步接上 MCP 或接口即可。
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant="primary"
                    size="md"
                    loading={copyingMd}
                    onClick={() => void handleCopyMarkdownPortfolio()}
                  >
                    <ClipboardCopy className="h-4 w-4" /> 一键复制当前持仓发给 AI
                  </Button>
                  {!isDemo && !serviceReady && (
                    <Button
                      variant="secondary"
                      size="md"
                      loading={creating}
                      onClick={() => void handleCreateToken()}
                    >
                      <KeyRound className="h-4 w-4" /> 一键生成 AI 密钥
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x border-t pt-3.5 text-xs">
                {[
                  {
                    icon: <ShieldCheck className="h-4 w-4 shrink-0" style={{ color: 'var(--status-success)' }} />,
                    title: '100% 严格只读隔离',
                    desc: 'AI 密钥只能查持仓与行情，绝不能下单、撤单、同步或改动系统设置。',
                  },
                  {
                    icon: <Lock className="h-4 w-4 shrink-0" style={{ color: 'var(--status-info)' }} />,
                    title: '券商账号自动脱敏',
                    desc: '返回数据自动剥离原始账号 ID 与券商 OAuth 密钥，仅保留脱敏标签。',
                  },
                  {
                    icon: <Zap className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} />,
                    title: '随时一键吊销',
                    desc: '每台设备/每个 AI 平台独立建一把密钥，不用时点一下立刻作废。',
                  },
                ].map((item) => (
                  <div
                    key={item.title}
                    className="py-2.5 sm:py-0 sm:px-3.5 first:sm:pl-0 last:sm:pr-0 flex items-start gap-2.5"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    {item.icon}
                    <div className="min-w-0">
                      <div className="font-semibold" style={{ color: 'var(--text)' }}>
                        {item.title}
                      </div>
                      <div className="mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                        {item.desc}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {isDemo && (
              <AlertBanner tone="info" title="当前处于访客演示模式">
                你可以自由浏览全部 AI 文档、OpenAPI 规范并在「在线试调」中用模拟组合测试接口；如需创建连接你真实美股持仓的只读密钥，请先{' '}
                <button
                  type="button"
                  onClick={() => navigate('/login')}
                  className="font-semibold underline cursor-pointer"
                  style={{ color: 'var(--accent)' }}
                >
                  登录管理员账号
                </button>
                。
              </AlertBanner>
            )}

            {/* Step 1: Create Token (if owner & no active token yet) */}
            {!isDemo && !freshToken && (
              <Card
                title="第 1 步：准备一把只读访问密钥"
                subtitle={
                  serviceReady
                    ? `当前已有 ${overview.active_token_count} 枚网页密钥${overview.static_token_configured ? '（另有服务器静态令牌）' : ''}在运行，可直接使用或为新 AI 工具再建一把`
                    : '点一下按钮即可生成专属只读密钥，系统会自动把它填进下方所有接入模板里'
                }
                icon={<KeyRound className="h-4 w-4" />}
                action={
                  <Button variant="ghost" size="xs" onClick={() => setTab('tokens')}>
                    管理全部密钥 →
                  </Button>
                }
              >
                <form
                  onSubmit={(e) => void handleCreateToken(e)}
                  className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3"
                >
                  <label className="flex-1 space-y-1 text-xs">
                    <span style={{ color: 'var(--text-muted)' }}>给这把密钥起个名字（方便以后区分）</span>
                    <input
                      type="text"
                      value={tokenName}
                      onChange={(e) => setTokenName(e.target.value)}
                      placeholder="例如：我的 Claude Desktop / ChatGPT / 手机快捷指令"
                      maxLength={64}
                      className="field"
                    />
                  </label>
                  <div className="sm:w-44 space-y-1 text-xs">
                    <span className="block" style={{ color: 'var(--text-muted)' }}>有效期</span>
                    <SelectPopover
                      fullWidth
                      size="md"
                      ariaLabel="密钥有效期"
                      value={expiryDays}
                      onChange={setExpiryDays}
                      options={EXPIRY_OPTIONS}
                    />
                  </div>
                  <Button type="submit" variant="primary" size="md" loading={creating}>
                    <Plus className="h-4 w-4" /> 生成只读密钥
                  </Button>
                </form>
              </Card>
            )}

            {/* Step 2: Pick Your AI Tool & Copy Ready-to-Use Config */}
            <Card
              title="第 2 步：选择你正在用的 AI，一键复制配置"
              subtitle="支持主流 MCP 客户端、ChatGPT Actions / Coze / Dify、任意对话式 AI 与脚本调用"
              icon={<Sparkles className="h-4 w-4" />}
            >
              <div className="space-y-4">
                <SegmentedControl<ClientPreset>
                  size="sm"
                  value={clientPreset}
                  onChange={setClientPreset}
                  options={[
                    { value: 'mcp', label: 'Claude / Cursor (MCP)' },
                    { value: 'chatgpt', label: 'ChatGPT / Coze / Dify' },
                    { value: 'chat_prompt', label: '直接发给对话 AI' },
                    { value: 'curl', label: '命令行 / 脚本' },
                  ]}
                />

                {clientPreset === 'mcp' && (
                  <div className="space-y-3">
                    <div className="text-xs leading-relaxed space-y-1" style={{ color: 'var(--text-secondary)' }}>
                      <p>
                        <strong>适合：</strong>Claude Desktop、Claude Code、Cursor、Windsurf、Cherry Studio、Meta Muse 等任何支持 <strong>Streamable HTTP MCP</strong> 的 AI 工具。
                      </p>
                      <p>
                        <strong>用法：</strong>打开你的 AI 软件 → 设置 → MCP 服务器 → 粘贴下方 JSON 配置保存即可。连上后直接问 AI：「<em>帮我看看今天美股持仓和盈亏</em>」。
                      </p>
                    </div>
                    <CodeBlock
                      title="MCP 客户端配置 (mcpServers JSON)"
                      code={mcpSnippet}
                      copied={copiedKey === 'mcp-cfg'}
                      onCopy={() => void copyText(mcpSnippet, 'MCP 客户端配置 JSON', 'mcp-cfg')}
                    />
                  </div>
                )}

                {clientPreset === 'chatgpt' && (
                  <div className="space-y-3">
                    <div className="text-xs leading-relaxed space-y-1.5" style={{ color: 'var(--text-secondary)' }}>
                      <p>
                        <strong>适合：</strong>ChatGPT（创建 Custom GPT → Actions）、扣子 Coze（插件导入）、Dify（自定义工具）、FastGPT 等支持 <strong>OpenAPI 规范导入</strong> 的平台。
                      </p>
                      <ol className="list-decimal pl-5 space-y-1">
                        <li>
                          在平台的「从 URL 导入 OpenAPI Schema」中粘贴下方 <strong>OpenAPI 3.1 地址</strong>：
                        </li>
                        <li>
                          鉴权方式（Authentication）选择 <strong>API Key → Bearer</strong>，填入你生成的只读密钥（<code className="mono">flk_ro_...</code>）。
                        </li>
                        <li>保存后 AI 就能自动学会调用全部 8 个持仓、研报、税批与股息接口。</li>
                      </ol>
                    </div>
                    <UrlCopyRow
                      label="OpenAPI 3.1 规范地址（推荐直接导入）"
                      url={openapiUrl}
                      copied={copiedKey === 'oai-url'}
                      onCopy={() => void copyText(openapiUrl, 'OpenAPI 3.1 地址', 'oai-url')}
                      openable
                    />
                    <UrlCopyRow
                      label="AI 文本总说明书（llms.txt）"
                      url={llmsUrl}
                      copied={copiedKey === 'llms-url2'}
                      onCopy={() => void copyText(llmsUrl, 'llms.txt 文档地址', 'llms-url2')}
                      openable
                    />
                  </div>
                )}

                {clientPreset === 'chat_prompt' && (
                  <div className="space-y-3">
                    <div className="text-xs leading-relaxed space-y-1" style={{ color: 'var(--text-secondary)' }}>
                      <p>
                        <strong>适合：</strong>支持联网或能执行工具的 AI 对话助手。把下面这段说明书连同地址直接发给它，AI 会自己读懂所有接口。
                      </p>
                      <p>
                        <strong>提示：</strong>如果当前聊天的 AI 不能携带请求头联网，请直接点击页面右上角的<strong>「一键复制持仓发给任意 AI」</strong>按钮，粘贴纯文本表格即可！
                      </p>
                    </div>
                    <CodeBlock
                      title="发送给 AI 助手的接入提示词"
                      code={chatPromptSnippet}
                      copied={copiedKey === 'chat-prompt'}
                      onCopy={() => void copyText(chatPromptSnippet, 'AI 接入提示词', 'chat-prompt')}
                    />
                  </div>
                )}

                {clientPreset === 'curl' && (
                  <div className="space-y-3">
                    <div className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      <strong>适合：</strong>Apple 快捷指令、Python 量化脚本、定时日报机器人或命令行快速测试。
                    </div>
                    <CodeBlock
                      title="curl 快速调用示例"
                      code={curlSnippet}
                      copied={copiedKey === 'curl-cmd'}
                      onCopy={() => void copyText(curlSnippet, 'curl 调用命令', 'curl-cmd')}
                    />
                  </div>
                )}
              </div>
            </Card>

            {/* Core URLs Quick Directory */}
            <Card
              title="核心接口与公开文档网址速查"
              subtitle="文档地址公开可读（不含任何个人资产数据），所有持仓数据接口均强制校验 Bearer 只读密钥"
              icon={<Code2 className="h-4 w-4" />}
            >
              <div className="space-y-2.5">
                <UrlCopyRow
                  label="面向 AI 的总说明书 (llms.txt · 公开文档)"
                  url={llmsUrl}
                  copied={copiedKey === 'url-llms'}
                  onCopy={() => void copyText(llmsUrl, 'llms.txt 网址', 'url-llms')}
                  openable
                />
                <UrlCopyRow
                  label="OpenAPI 3.1 接口规范 (JSON · 公开文档)"
                  url={openapiUrl}
                  copied={copiedKey === 'url-oai'}
                  onCopy={() => void copyText(openapiUrl, 'OpenAPI 规范网址', 'url-oai')}
                  openable
                />
                <UrlCopyRow
                  label="Streamable HTTP MCP 端点 (POST · 需 Bearer 密钥)"
                  url={mcpUrl}
                  copied={copiedKey === 'url-mcp'}
                  onCopy={() => void copyText(mcpUrl, 'MCP 接入地址', 'url-mcp')}
                />
                <UrlCopyRow
                  label="一键全量持仓快照 REST API (GET · 需 Bearer 密钥)"
                  url={snapshotUrl}
                  copied={copiedKey === 'url-snap'}
                  onCopy={() => void copyText(snapshotUrl, '持仓快照接口地址', 'url-snap')}
                />
              </div>
            </Card>
          </div>
        )}

        {/* ==================== Tab 2: Access Token Management ==================== */}
        {tab === 'tokens' && overview && (
          <div className="space-y-6">
            {isDemo ? (
              <Card title="访问密钥管理" subtitle="仅管理员主账号可创建、查看与吊销只读 AI 密钥" icon={<KeyRound className="h-4 w-4" />}>
                <EmptyState
                  icon={<Lock className="h-6 w-6" />}
                  title="访客演示模式不可管理密钥"
                  description="登录后即可在网页上随时生成独立的只读 AI 密钥，并查看每把密钥的最近使用时间或一键吊销。"
                  action={
                    <Button variant="primary" size="md" onClick={() => navigate('/login')}>
                      <LogIn className="h-4 w-4" /> 登录管理员账号
                    </Button>
                  }
                />
              </Card>
            ) : (
              <>
                <Card
                  title="新建只读 AI 访问密钥"
                  subtitle="每把密钥仅存 SHA-256 哈希，支持同时接入 MCP (POST /mcp) 与全部只读 REST 接口 (/api/ai/v1/*)"
                  icon={<Plus className="h-4 w-4" />}
                >
                  <form
                    onSubmit={(e) => void handleCreateToken(e)}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
                  >
                    <label className="sm:col-span-6 space-y-1 text-xs">
                      <span style={{ color: 'var(--text-muted)' }}>密钥用途备注</span>
                      <input
                        type="text"
                        value={tokenName}
                        onChange={(e) => setTokenName(e.target.value)}
                        placeholder="如：Claude Desktop / Cursor / ChatGPT 组合分析"
                        maxLength={64}
                        className="field"
                        data-testid="ai-token-name-input"
                      />
                    </label>
                    <div className="sm:col-span-3 space-y-1 text-xs">
                      <span className="block" style={{ color: 'var(--text-muted)' }}>有效期</span>
                      <SelectPopover
                        fullWidth
                        size="md"
                        ariaLabel="密钥有效期"
                        value={expiryDays}
                        onChange={setExpiryDays}
                        options={EXPIRY_OPTIONS}
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <Button
                        type="submit"
                        variant="primary"
                        size="md"
                        className="w-full"
                        loading={creating}
                        data-testid="ai-token-create-btn"
                      >
                        <KeyRound className="h-4 w-4" /> 创建密钥
                      </Button>
                    </div>
                  </form>
                </Card>

                <Card
                  title={`已签发的 AI 访问密钥 (${tokens.length})`}
                  subtitle="若某台设备丢失或不再使用，点击「吊销」即可在毫秒内彻底阻断访问"
                  icon={<KeyRound className="h-4 w-4" />}
                  action={
                    <Button variant="ghost" size="xs" onClick={() => void refetch()}>
                      <RefreshCw className="h-3.5 w-3.5" /> 刷新
                    </Button>
                  }
                >
                  <div className="space-y-3">
                    {overview.static_token_configured && (
                      <div
                        className="rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                        style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                      >
                        <div className="space-y-0.5">
                          <div className="font-semibold flex items-center gap-2">
                            服务器配置文件静态令牌 (config.yaml)
                            <Badge tone="info">只读有效</Badge>
                          </div>
                          <div style={{ color: 'var(--text-muted)' }}>
                            通过服务端 <code className="mono">mcp.readonly_token</code> 配置，继续保持兼容可用。
                          </div>
                        </div>
                      </div>
                    )}

                    {tokens.length === 0 ? (
                      <EmptyState
                        icon={<KeyRound className="h-6 w-6" />}
                        title="尚未在网页创建 AI 密钥"
                        description="在上方输入备注名并点击「创建密钥」，即可获得一把可随时吊销的只读令牌。"
                      />
                    ) : (
                      <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                        {tokens.map((tok) => (
                          <div
                            key={tok.id}
                            data-testid={`ai-token-row-${tok.id}`}
                            className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                            style={{
                              borderColor: 'var(--border)',
                              opacity: tok.active ? 1 : 0.65,
                            }}
                          >
                            <div className="space-y-1 min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-[13.5px] truncate">{tok.name}</span>
                                <code
                                  className="mono text-[11px] rounded-md px-1.5 py-0.5"
                                  style={{
                                    backgroundColor: 'var(--surface-subtle)',
                                    color: 'var(--text-secondary)',
                                    boxShadow: 'inset 0 0 0 1px var(--border)',
                                  }}
                                >
                                  {tok.token_prefix}
                                </code>
                                <Badge tone={tok.active ? 'success' : tok.expired ? 'warning' : 'neutral'}>
                                  {tok.active ? '生效中' : tok.expired ? '已过期' : '已吊销'}
                                </Badge>
                                <Badge tone="neutral">只读</Badge>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                                <span>创建于 {fmtRelativeTime(tok.created_at)}</span>
                                <span>
                                  最近调用：{tok.last_used_at ? fmtRelativeTime(tok.last_used_at) : '尚未使用'}
                                </span>
                                <span>
                                  有效期：{tok.expires_at ? `至 ${tok.expires_at.slice(0, 10)}` : '永不过期'}
                                </span>
                                {tok.revoked_at && <span>吊销于 {fmtRelativeTime(tok.revoked_at)}</span>}
                              </div>
                            </div>
                            <div className="shrink-0">
                              {tok.active && (
                                <Button
                                  variant="danger"
                                  size="xs"
                                  loading={revokingId === tok.id}
                                  onClick={() => void handleRevokeToken(tok)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" /> 吊销
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>
              </>
            )}
          </div>
        )}

        {/* ==================== Tab 3: Complete API & MCP Reference ==================== */}
        {tab === 'docs' && overview && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <SectionHeader
                title="AI 开放能力完整参考手册"
                description="REST HTTP 接口与 Streamable HTTP MCP 底层共享同一份实时脱敏数据引擎"
              />
              <SegmentedControl<DocsViewMode>
                size="sm"
                value={docsMode}
                onChange={setDocsMode}
                options={[
                  { value: 'rest', label: `HTTP REST 接口 (${endpoints.length})` },
                  { value: 'mcp', label: `MCP 工具 (${mcpTools.length})` },
                ]}
              />
            </div>

            {docsMode === 'rest' ? (
              <div className="space-y-4">
                {endpoints.map((ep) => {
                  const fullExample = `${baseUrl}${ep.example_path}`;
                  const curlCmd = `curl -s -H "Authorization: Bearer ${displayToken}" "${fullExample}"`;
                  return (
                    <Card
                      key={ep.id}
                      title={ep.title}
                      subtitle={ep.summary}
                      action={
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ep.recommended && <Badge tone="accent">推荐首选</Badge>}
                          {ep.supports_markdown && <Badge tone="info">支持 Markdown</Badge>}
                          <Badge tone="neutral">{ep.category}</Badge>
                        </div>
                      }
                    >
                      <div className="space-y-3.5 text-xs">
                        <div
                          className="rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Badge tone="success">{ep.method}</Badge>
                            <code className="mono text-[12.5px] font-semibold break-all">{ep.path}</code>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => void copyText(curlCmd, `${ep.title} curl 示例`, `ep-${ep.id}`)}
                            >
                              {copiedKey === `ep-${ep.id}` ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                              复制 curl
                            </Button>
                            <Button variant="secondary" size="xs" onClick={() => jumpToPlayground(ep)}>
                              <Play className="h-3 w-3" /> 立即试调
                            </Button>
                          </div>
                        </div>

                        {ep.use_cases.length > 0 && (
                          <div className="space-y-1">
                            <div className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
                              你可以这样问 AI：
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {ep.use_cases.map((uc) => (
                                <span
                                  key={uc}
                                  className="rounded-full px-2.5 py-1 text-[11.5px]"
                                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)' }}
                                >
                                  “{uc}”
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {ep.params.length > 0 && (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-[12px]">
                              <thead>
                                <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)' }}>
                                  <th className="py-1.5 pr-3 font-medium">参数名</th>
                                  <th className="py-1.5 pr-3 font-medium">位置 / 类型</th>
                                  <th className="py-1.5 pr-3 font-medium">默认值</th>
                                  <th className="py-1.5 font-medium">说明</th>
                                </tr>
                              </thead>
                              <tbody>
                                {ep.params.map((p) => (
                                  <tr key={p.name} style={{ borderBottom: '1px solid var(--border)' }}>
                                    <td className="py-2 pr-3 mono font-semibold whitespace-nowrap">
                                      {p.name}
                                      {p.required && (
                                        <span className="ml-1 text-[10px]" style={{ color: 'var(--status-danger)' }}>
                                          *必填
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2 pr-3 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                                      {p.in} · {p.type}
                                    </td>
                                    <td className="py-2 pr-3 mono whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
                                      {p.default || '—'}
                                    </td>
                                    <td className="py-2" style={{ color: 'var(--text-secondary)' }}>
                                      {p.description}
                                      {p.enum && p.enum.length > 0 && (
                                        <span className="ml-1.5 mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                          [{p.enum.join(' | ')}]
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </Card>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-4">
                <AlertBanner tone="info" title={`MCP Streamable HTTP 端点：POST ${mcpUrl}`}>
                  遵循 MCP 2025-03-26 JSON-RPC 2.0 协议，支持 <code className="mono">initialize</code>、<code className="mono">ping</code>、<code className="mono">tools/list</code> 与 <code className="mono">tools/call</code>，所有工具均标注 <code className="mono">readOnlyHint: true</code>。
                </AlertBanner>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {mcpTools.map((tool) => {
                    const matchedEp = endpoints.find((e) => e.tool_name === tool.name);
                    const rpcSample = JSON.stringify(
                      {
                        jsonrpc: '2.0',
                        id: 1,
                        method: 'tools/call',
                        params: {
                          name: tool.name,
                          arguments: tool.name === 'get_symbol_research' ? { symbol: 'NVDA' } : {},
                        },
                      },
                      null,
                      2
                    );
                    return (
                      <Card
                        key={tool.name}
                        title={matchedEp?.title || tool.name}
                        subtitle={tool.name}
                        action={<Badge tone="success">Read-Only</Badge>}
                      >
                        <div className="space-y-3 text-xs">
                          <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                            {tool.description}
                          </p>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => void copyText(rpcSample, `MCP ${tool.name} 调用示例`, `mcp-${tool.name}`)}
                            >
                              {copiedKey === `mcp-${tool.name}` ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                              复制 JSON-RPC
                            </Button>
                            {matchedEp && (
                              <Button variant="secondary" size="xs" onClick={() => jumpToPlayground(matchedEp)}>
                                <Play className="h-3 w-3" /> 在线试调
                              </Button>
                            )}
                          </div>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== Tab 4: Live Interactive Playground ==================== */}
        {tab === 'playground' && overview && (
          <div className="space-y-5">
            <Card
              title="在线接口试调实验室"
              subtitle={
                isDemo
                  ? '访客演示模式下使用双券商模拟组合实时演练，你可以直接看到 AI 调用接口时拿到的数据格式'
                  : '无需写代码或命令行，点一下即可实时预览 AI 读取到的脱敏数据（JSON 与 Markdown）'
              }
              icon={<Terminal className="h-4 w-4" />}
            >
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                  <div
                    className={`${
                      selectedTool === 'get_holdings'
                        ? 'md:col-span-6'
                        : selectedTool === 'get_full_portfolio_snapshot' || selectedTool === 'get_symbol_research'
                        ? 'md:col-span-7'
                        : selectedTool === 'get_tax_lots_and_wash_sale' || selectedTool === 'get_dividends_and_ledger'
                        ? 'md:col-span-5'
                        : 'md:col-span-10'
                    } space-y-1 text-xs`}
                  >
                    <span className="block" style={{ color: 'var(--text-muted)' }}>选择要测试的接口 / MCP 工具</span>
                    <SelectPopover
                      fullWidth
                      size="md"
                      testId="ai-playground-tool-select"
                      ariaLabel="选择要测试的接口或 MCP 工具"
                      value={selectedTool}
                      onChange={handleSelectTool}
                      popoverMinWidth={300}
                      options={endpoints.map((ep) => ({
                        value: ep.tool_name,
                        label: `${ep.title} (${ep.path})`,
                        hint: ep.category,
                      }))}
                    />
                  </div>

                  {(selectedTool === 'get_symbol_research' ||
                    selectedTool === 'get_holdings' ||
                    selectedTool === 'get_tax_lots_and_wash_sale' ||
                    selectedTool === 'get_dividends_and_ledger') && (
                    <label
                      className={`${
                        selectedTool === 'get_symbol_research' ? 'md:col-span-3' : 'md:col-span-2'
                      } space-y-1 text-xs`}
                    >
                      <span style={{ color: 'var(--text-muted)' }}>
                        股票代码{selectedTool === 'get_symbol_research' ? ' *' : ' (可选)'}
                      </span>
                      <input
                        type="text"
                        value={pgSymbol}
                        onChange={(e) => {
                          autoSeededSymbolRef.current = false;
                          setPgSymbol(e.target.value.toUpperCase());
                        }}
                        placeholder="NVDA"
                        className="field mono uppercase"
                      />
                    </label>
                  )}

                  {selectedTool === 'get_holdings' && (
                    <>
                      <div className="md:col-span-2 space-y-1 text-xs">
                        <span className="block" style={{ color: 'var(--text-muted)' }}>券商过滤</span>
                        <SelectPopover
                          fullWidth
                          size="md"
                          ariaLabel="券商过滤"
                          value={pgBroker}
                          onChange={setPgBroker}
                          options={[
                            { value: '', label: '全部券商' },
                            { value: 'schwab', label: 'Schwab' },
                            { value: 'ibkr', label: 'IBKR' },
                            { value: 'csv_manual', label: 'CSV 手动' },
                          ]}
                        />
                      </div>
                      <div className="md:col-span-2 space-y-1 text-xs">
                        <span className="block" style={{ color: 'var(--text-muted)' }}>排序方式</span>
                        <SelectPopover
                          fullWidth
                          size="md"
                          ariaLabel="排序方式"
                          value={pgSortBy}
                          onChange={setPgSortBy}
                          options={[
                            { value: 'weight', label: '按权重' },
                            { value: 'market_value', label: '按市值' },
                            { value: 'day_change', label: '按今日盈亏' },
                            { value: 'unrealized_pl', label: '按累计浮盈亏' },
                          ]}
                        />
                      </div>
                    </>
                  )}

                  {selectedTool === 'get_tax_lots_and_wash_sale' && (
                    <div className="md:col-span-3 space-y-1 text-xs">
                      <span className="block" style={{ color: 'var(--text-muted)' }}>成本法口径</span>
                      <SelectPopover
                        fullWidth
                        size="md"
                        ariaLabel="成本法口径"
                        value={pgMethod}
                        onChange={setPgMethod}
                        options={[
                          { value: 'hifo', label: 'HIFO (默认)' },
                          { value: 'fifo', label: 'FIFO' },
                          { value: 'avg', label: 'AVG 均价' },
                        ]}
                      />
                    </div>
                  )}

                  {selectedTool === 'get_dividends_and_ledger' && (
                    <label className="md:col-span-3 space-y-1 text-xs">
                      <span style={{ color: 'var(--text-muted)' }}>回看天数</span>
                      <input
                        type="number"
                        min={1}
                        max={730}
                        value={pgDays}
                        onChange={(e) => setPgDays(e.target.value)}
                        className="field num"
                      />
                    </label>
                  )}

                  {(selectedTool === 'get_full_portfolio_snapshot' || selectedTool === 'get_holdings') && (
                    <label
                      className={`${
                        selectedTool === 'get_holdings' ? 'md:col-span-10' : 'md:col-span-3'
                      } flex items-center gap-2 h-10 text-xs cursor-pointer select-none`}
                    >
                      <input
                        type="checkbox"
                        checked={pgIncludeLots}
                        onChange={(e) => setPgIncludeLots(e.target.checked)}
                        className="h-4 w-4 rounded"
                      />
                      <span style={{ color: 'var(--text-secondary)' }}>附带 HIFO 税务批次</span>
                    </label>
                  )}

                  <div className="md:col-span-2">
                    <Button
                      variant="primary"
                      size="md"
                      className="w-full"
                      loading={pgRunning}
                      onClick={() => void runPlayground()}
                      data-testid="ai-playground-run-btn"
                    >
                      <Play className="h-3.5 w-3.5" /> 运行试调
                    </Button>
                  </div>
                </div>

                {pgResult && (
                  <div className="space-y-3 pt-2" data-testid="ai-playground-output">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Badge tone="success">200 OK</Badge>
                        <Badge tone="neutral">{pgResult.tool}</Badge>
                        <span className="num" style={{ color: 'var(--text-muted)' }}>
                          耗时 {pgResult.duration_ms} ms
                        </span>
                        {pgResult.is_demo && <Badge tone="info">演示数据</Badge>}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {pgResult.markdown && (
                          <SegmentedControl<'json' | 'markdown'>
                            size="xs"
                            value={pgView}
                            onChange={setPgView}
                            options={[
                              { value: 'markdown', label: 'Markdown 摘要' },
                              { value: 'json', label: '原始 JSON' },
                            ]}
                          />
                        )}
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => {
                            const text =
                              pgView === 'markdown' && pgResult.markdown
                                ? pgResult.markdown
                                : JSON.stringify(pgResult.result, null, 2);
                            void copyText(text, pgView === 'markdown' ? 'Markdown 结果' : 'JSON 结果', 'pg-copy');
                          }}
                        >
                          {copiedKey === 'pg-copy' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                          复制结果
                        </Button>
                      </div>
                    </div>

                    <pre
                      className="mono text-[11.5px] leading-relaxed rounded-2xl p-4 overflow-x-auto max-h-[520px] overflow-y-auto"
                      style={{
                        backgroundColor: 'var(--surface-subtle)',
                        color: 'var(--text)',
                        boxShadow: 'inset 0 0 0 1px var(--border)',
                      }}
                    >
                      {pgView === 'markdown' && pgResult.markdown
                        ? pgResult.markdown
                        : JSON.stringify(pgResult.result, null, 2)}
                    </pre>
                  </div>
                )}
              </div>
            </Card>
          </div>
        )}
      </div>
    </div>
  );
};

/* ---------- Helper UI Subcomponents ---------- */

const CodeBlock: React.FC<{
  title: string;
  code: string;
  copied: boolean;
  onCopy: () => void;
}> = ({ title, code, copied, onCopy }) => (
  <div
    className="rounded-[var(--radius-card)] overflow-hidden"
    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
  >
    <div
      className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
      style={{ borderBottom: '1px solid var(--border)' }}
    >
      <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
        {title}
      </span>
      <Button variant="secondary" size="xs" onClick={onCopy}>
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? '已复制' : '一键复制'}
      </Button>
    </div>
    <pre className="mono text-[11.5px] leading-relaxed p-3.5 overflow-x-auto select-all">{code}</pre>
  </div>
);

const UrlCopyRow: React.FC<{
  label: string;
  url: string;
  copied: boolean;
  onCopy: () => void;
  openable?: boolean;
}> = ({ label, url, copied, onCopy, openable = false }) => (
  <div
    className="rounded-[var(--radius-control)] px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
    style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
  >
    <div className="min-w-0 space-y-0.5">
      <div className="text-[11.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
        {label}
      </div>
      <code className="mono text-[12.5px] font-semibold break-all select-all">{url}</code>
    </div>
    <div className="flex items-center gap-1.5 shrink-0">
      <Button variant="secondary" size="xs" onClick={onCopy}>
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        {copied ? '已复制' : '复制'}
      </Button>
      {openable && safeExternalUrl(url) && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            const safe = safeExternalUrl(url);
            if (safe) window.open(safe, '_blank', 'noopener,noreferrer');
          }}
        >
          <ExternalLink className="h-3.5 w-3.5" /> 打开
        </Button>
      )}
    </div>
  </div>
);
