import React, { useRef, useState } from 'react';
import { Upload, FileText, Download, AlertTriangle } from 'lucide-react';
import { api, ApiError, downloadEndpointFile } from '../../api/client';
import { usePreferences } from '../../context/PreferencesContext';
import { useInvalidatePortfolio } from '../../hooks/useAppQueries';
import { Button, Modal } from '../ui/Primitives';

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
        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          支持 Charles Schwab 网页版 <strong>Positions → Export</strong> 导出的单账户或 All Accounts 多账户 CSV（自动识别正负现金余额、CUSIP 固收与多账户分段）。
        </p>

        <div
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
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
            backgroundColor: dragging ? 'var(--accent-soft)' : 'var(--surface-subtle)',
          }}
          className="flex flex-col items-center justify-center rounded-xl py-6 px-4 text-center cursor-pointer transition-colors"
        >
          <Upload className="h-6 w-6 mb-2" style={{ color: 'var(--accent)' }} />
          <p className="text-xs font-medium">点击选择文件或拖拽 .csv / .txt 至此（上限 3 MB）</p>
          {text && (
            <p className="mt-1 text-[11px] flex items-center gap-1" style={{ color: 'var(--status-success)' }}>
              <FileText className="h-3.5 w-3.5" />
              已载入 {filename}（{text.length.toLocaleString()} 字符）
            </p>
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

        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor="csv-textarea" className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              或直接粘贴 CSV 文本
            </label>
            <button
              type="button"
              onClick={() => void downloadEndpointFile('/api/v1/import/template', 'positions_template.csv')}
              className="inline-flex items-center gap-1 text-xs cursor-pointer hover:underline"
              style={{ color: 'var(--accent)' }}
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
            placeholder="Symbol,Description,Quantity,Average Cost,Cost Basis,Security Type&#10;AAPL,APPLE INC,10.5,180.25,1892.63,Equity"
            className="num w-full rounded-xl p-3 text-xs outline-none resize-y"
            style={{ backgroundColor: 'var(--surface-subtle)', border: '1px solid var(--border-strong)' }}
          />
        </div>

        {error && (
          <div
            className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs"
            style={{ backgroundColor: 'var(--status-danger-soft)', color: 'var(--status-danger)' }}
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" loading={loading}>
            解析并同步持仓
          </Button>
        </div>
      </form>
    </Modal>
  );
};
