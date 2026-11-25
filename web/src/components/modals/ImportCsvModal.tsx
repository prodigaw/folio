import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, FileText, Upload, X } from 'lucide-react';
import { api, ApiError, downloadEndpointFile } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useInvalidatePortfolio } from '../../hooks/useAppQueries';
import { Badge, Button, Modal } from '../ui/Primitives';

export const ImportCsvModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { toast } = usePreferences();
  const invalidate = useInvalidatePortfolio();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const [text, setText] = useState('');
  const [filename, setFilename] = useState('positions.csv');
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleFile = async (file: File) => {
    setError('');
    if (file.size > 3 * 1024 * 1024) {
      setError('文件大小不能超过 3 MB');
      return;
    }
    const content = await file.text();
    setText(content);
    setFilename(file.name);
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
      const res = await api.importCsv(text, filename);
      invalidate();
      toast(`导入成功：已解析 ${res.imported} 条分账户持仓${res.saw_cash ? '并更新现金余额' : ''}`, 'success');
      setText('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导入失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="导入嘉信持仓 CSV" maxWidth="max-w-xl">
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Format Guidance Banner */}
        <div
          className="rounded-2xl p-3.5 flex items-start gap-3"
          style={{ backgroundColor: 'var(--surface-subtle)', boxShadow: 'inset 0 0 0 1px var(--border)' }}
        >
          <span
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
            style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            <FileSpreadsheet className="h-4 w-4" />
          </span>
          <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            支持 Charles Schwab 网页版 <strong style={{ color: 'var(--text)' }}>Positions → Export</strong>{' '}
            导出的单账户或 All Accounts 多账户 CSV（自动识别正负现金余额、CUSIP 固收与多账户分段）。
          </p>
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
          className="press flex flex-col items-center justify-center rounded-2xl py-7 px-4 text-center cursor-pointer transition-all"
        >
          <span
            className="mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl"
            style={{
              backgroundColor: text ? 'var(--status-success-soft)' : 'var(--accent-soft)',
              color: text ? 'var(--status-success)' : 'var(--accent)',
            }}
          >
            {text ? <CheckCircle2 className="h-6 w-6" /> : <Upload className="h-6 w-6" />}
          </span>

          <p className="text-[13.5px] font-semibold tracking-tight">
            点击选择文件或拖拽 .csv / .txt 至此（上限 3 MB）
          </p>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-muted)' }}>
            UTF-8 文本解析 · 本地直传服务端校验入库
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

        {/* Raw CSV Paste Area */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="csv-textarea" className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
              或直接粘贴 CSV 文本
            </label>
            <button
              type="button"
              onClick={() => void downloadEndpointFile('/api/v1/import/template', 'positions_template.csv')}
              className="press inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Download className="h-3.5 w-3.5" />
              下载示例模板
            </button>
          </div>
          <textarea
            id="csv-textarea"
            rows={5}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={'Symbol,Description,Quantity,Average Cost,Cost Basis,Security Type\nAAPL,APPLE INC,10.5,180.25,1892.63,Equity'}
            className="mono w-full rounded-2xl p-3.5 text-xs leading-relaxed outline-none resize-y transition-[border-color,box-shadow]"
            style={{
              backgroundColor: 'var(--surface-inset)',
              border: '1px solid var(--border)',
              color: 'var(--text)',
            }}
          />
        </div>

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
            解析并同步持仓
          </Button>
        </div>
      </form>
    </Modal>
  );
};
