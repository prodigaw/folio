import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, FileText, Sparkles, Upload, X } from 'lucide-react';
import { api, ApiError, downloadEndpointFile } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useInvalidatePortfolio } from '../../hooks/useAppQueries';
import type { CSVPreviewResponse } from '../../types/api';
import { Badge, Button, Modal } from '../ui/Primitives';

const MAPPING_FIELDS: Array<{ key: string; label: string; required?: boolean }> = [
  { key: 'symbol', label: '股票代码 (Symbol)', required: true },
  { key: 'quantity', label: '持股数量 (Qty)', required: true },
  { key: 'avg_cost', label: '成本均价 (Avg Cost)' },
  { key: 'cost_basis', label: '总成本 (Cost Basis)' },
  { key: 'description', label: '证券名称 (Name)' },
  { key: 'asset_type', label: '资产类型 (Stock/ETF)' },
  { key: 'market_value', label: '市值/现金 (Value)' },
  { key: 'account', label: '子账户列 (Account)' },
];

export const ImportCsvModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { toast } = usePreferences();
  const invalidate = useInvalidatePortfolio();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [importMode, setImportMode] = useState<'generic' | 'schwab'>('generic');
  const [text, setText] = useState('');
  const [filename, setFilename] = useState('positions.csv');
  const [brokerLabel, setBrokerLabel] = useState('Webull');
  const [accountLabel, setAccountLabel] = useState('外部美股账户');
  const [preview, setPreview] = useState<CSVPreviewResponse | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [previewLoading, setPreviewLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const runPreview = async (csvContent: string) => {
    if (!csvContent.trim()) {
      setPreview(null);
      return;
    }
    setPreviewLoading(true);
    setError('');
    try {
      const res = await api.previewCsv(csvContent);
      setPreview(res);
      setMapping(res.suggested_mapping ?? {});
      if (res.detected_preset === 'schwab') {
        setImportMode('schwab');
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof ApiError ? err.message : '预览解析失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleFile = async (file: File) => {
    setError('');
    if (file.size > 3 * 1024 * 1024) {
      setError('文件大小不能超过 3 MB');
      return;
    }
    const content = await file.text();
    setText(content);
    setFilename(file.name);
    void runPreview(content);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) {
      setError('请上传 CSV 文件或粘贴持仓文本');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res =
        importMode === 'generic'
          ? await api.importCsv(text, filename, {
              mode: 'generic',
              broker_label: brokerLabel.trim() || 'manual',
              account_label: accountLabel.trim() || brokerLabel.trim() || '外部美股账户',
              column_mapping: mapping,
            })
          : await api.importCsv(text, filename, { mode: 'schwab' });
      invalidate();
      toast(
        `导入成功：已解析 ${res.imported} 条美股持仓${res.account_label ? `（${res.account_label}）` : ''}${res.saw_cash ? '并更新现金余额' : ''}`,
        'success'
      );
      setText('');
      setPreview(null);
      setMapping({});
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导入失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="导入美股券商持仓 CSV" maxWidth="max-w-2xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Mode Switcher */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setImportMode('generic')}
            className="press rounded-2xl p-3 text-left transition-all cursor-pointer"
            style={{
              backgroundColor: importMode === 'generic' ? 'var(--accent-soft)' : 'var(--surface-subtle)',
              boxShadow:
                importMode === 'generic' ? 'inset 0 0 0 1.5px var(--accent)' : 'inset 0 0 0 1px var(--border)',
            }}
          >
            <div className="text-[13px] font-semibold flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              通用美股券商（列映射）
            </div>
            <p className="text-[11.5px] mt-1 leading-snug" style={{ color: 'var(--text-secondary)' }}>
              支持富途 / 微牛 / 长桥 / 第一证券 / 盈透等任意 CSV，存入独立分组，不覆盖实时 API 持仓
            </p>
          </button>
          <button
            type="button"
            onClick={() => setImportMode('schwab')}
            className="press rounded-2xl p-3 text-left transition-all cursor-pointer"
            style={{
              backgroundColor: importMode === 'schwab' ? 'var(--accent-soft)' : 'var(--surface-subtle)',
              boxShadow:
                importMode === 'schwab' ? 'inset 0 0 0 1.5px var(--accent)' : 'inset 0 0 0 1px var(--border)',
            }}
          >
            <div className="text-[13px] font-semibold flex items-center gap-1.5">
              <FileSpreadsheet className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
              嘉信原样直导（Schwab CSV）
            </div>
            <p className="text-[11.5px] mt-1 leading-snug" style={{ color: 'var(--text-secondary)' }}>
              直接导入 Charles Schwab Positions 导出文件（仅在嘉信 CSV 模式下覆盖嘉信持仓）
            </p>
          </button>
        </div>

        {/* Interactive Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFile(f);
          }}
          onClick={() => fileRef.current?.click()}
          style={{
            border: `1.5px dashed ${dragging ? 'var(--accent)' : 'var(--border-strong)'}`,
            background: dragging
              ? 'radial-gradient(100% 100% at 50% 0%, var(--accent-soft), var(--surface-subtle))'
              : 'var(--surface-subtle)',
          }}
          className="press flex flex-col items-center justify-center rounded-2xl py-6 px-4 text-center cursor-pointer transition-all"
        >
          <span
            className="mb-2.5 inline-flex h-11 w-11 items-center justify-center rounded-2xl"
            style={{
              backgroundColor: text ? 'var(--status-success-soft)' : 'var(--accent-soft)',
              color: text ? 'var(--status-success)' : 'var(--accent)',
            }}
          >
            {text ? <CheckCircle2 className="h-5 w-5" /> : <Upload className="h-5 w-5" />}
          </span>

          <p className="text-[13px] font-semibold tracking-tight">
            点击选择文件或拖拽 .csv / .txt 至此（上限 3 MB）
          </p>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            自动过滤期权与合计行 · 自动识别 US.NVDA 前缀与碎股数量
          </p>

          {text && (
            <div
              className="mt-3 inline-flex items-center gap-2 rounded-full pl-3 pr-2 py-1 text-xs font-semibold"
              style={{ backgroundColor: 'var(--status-success-soft)', color: 'var(--status-success)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate max-w-[220px]">{filename}</span>
              <Badge tone="success">{text.length.toLocaleString()} 字符</Badge>
              <button
                type="button"
                aria-label="清除已载入文件"
                onClick={() => {
                  setText('');
                  setFilename('positions.csv');
                  setPreview(null);
                  setMapping({});
                }}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full cursor-pointer hover:bg-black/10"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
            }}
          />
        </div>

        {/* Generic Broker Metadata & Column Mapping Wizard */}
        {importMode === 'generic' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                券商标识（英文简写，用于独立分组）
              </label>
              <input
                type="text"
                value={brokerLabel}
                onChange={(e) => setBrokerLabel(e.target.value)}
                placeholder="如 Webull / Futu / Longbridge / Firstrade"
                className="w-full h-9 rounded-xl px-3 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                显示账户名称
              </label>
              <input
                type="text"
                value={accountLabel}
                onChange={(e) => setAccountLabel(e.target.value)}
                placeholder="如 微牛美股 / 富途美股"
                className="w-full h-9 rounded-xl px-3 text-xs outline-none"
                style={{
                  backgroundColor: 'var(--surface-inset)',
                  border: '1px solid var(--border)',
                  color: 'var(--text)',
                }}
              />
            </div>
          </div>
        )}

        {/* Raw CSV Paste Area */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="csv-textarea" className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              或直接粘贴 CSV 文本
            </label>
            <div className="flex items-center gap-2">
              {text.trim() && (
                <button
                  type="button"
                  disabled={previewLoading}
                  onClick={() => void runPreview(text)}
                  className="press inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold cursor-pointer"
                  style={{ backgroundColor: 'var(--surface-subtle)', color: 'var(--text)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
                >
                  <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--accent)' }} />
                  {previewLoading ? '识别中…' : '智能预览列映射'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void downloadEndpointFile('/api/v1/import/template', 'positions_template.csv')}
                className="press inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                <Download className="h-3.5 w-3.5" />
                示例模板
              </button>
            </div>
          </div>
          <textarea
            id="csv-textarea"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Symbol,Description,Quantity,Average Cost,Cost Basis,Security Type\nNVDA,NVIDIA CORP,12.5,120.40,1505.00,Equity'}
            className="mono w-full rounded-2xl p-3.5 text-xs leading-relaxed outline-none resize-y transition-[border-color,box-shadow]"
            style={{
              backgroundColor: 'var(--surface-inset)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
            }}
          />
        </div>

        {/* Interactive Column Mapping + Sample Data Preview */}
        {importMode === 'generic' && preview && preview.headers.length > 0 && (
          <div
            className="rounded-2xl p-3.5 space-y-3"
            style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold">
                智能识别到 {preview.headers.length} 列 · 共约 {preview.total_rows} 行数据（可微调列对应关系）
              </div>
              <Badge tone="info">自动匹配</Badge>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {MAPPING_FIELDS.map((fld) => {
                const curVal = mapping[fld.key] !== undefined ? String(mapping[fld.key]) : '-1';
                return (
                  <div key={fld.key} className="space-y-1">
                    <label className="text-[11px] font-medium block truncate" style={{ color: 'var(--text-secondary)' }}>
                      {fld.label}
                      {fld.required && <span style={{ color: 'var(--status-danger)' }}> *</span>}
                    </label>
                    <select
                      value={curVal}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setMapping((prev) => {
                          const next = { ...prev };
                          if (v < 0) delete next[fld.key];
                          else next[fld.key] = v;
                          return next;
                        });
                      }}
                      className="w-full h-8 rounded-lg px-2 text-[11.5px] outline-none"
                      style={{
                        backgroundColor: 'var(--surface)',
                        border: '1px solid var(--border)',
                        color: 'var(--text)',
                      }}
                    >
                      <option value="-1">（不映射）</option>
                      {preview.headers.map((h, idx) => (
                        <option key={idx} value={idx}>
                          列{idx + 1}: {h}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>

            {preview.sample_rows.length > 0 && (
              <div className="overflow-x-auto rounded-xl" style={{ border: '1px solid var(--border)' }}>
                <table className="w-full text-[11px] text-left">
                  <thead style={{ backgroundColor: 'var(--surface)' }}>
                    <tr>
                      {preview.headers.map((h, i) => (
                        <th key={i} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample_rows.slice(0, 4).map((row, rIdx) => (
                      <tr key={rIdx} style={{ borderTop: '1px solid var(--border)' }}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-2.5 py-1.5 whitespace-nowrap num" style={{ color: 'var(--text-secondary)' }}>
                            {cell || '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl px-4 py-3 text-[12.5px] font-medium"
            style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-2 sm:flex sm:justify-end gap-2.5 pt-1">
          <Button type="button" variant="secondary" size="md" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="md" loading={loading}>
            {importMode === 'generic' ? '按列映射导入并同步行情' : '解析嘉信 CSV 并同步'}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
