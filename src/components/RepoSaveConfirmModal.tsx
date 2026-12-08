import React, { useEffect, useState } from 'react';
import { FileCode2, GitBranch, ShieldCheck, X } from 'lucide-react';

export interface RepoPendingSaveFile {
  path: string;
  code: string;
  lang?: string;
}

export interface RepoPendingSavePayload {
  title?: string;
  repoFullName: string;
  branch: string;
  commitMessage: string;
  files: RepoPendingSaveFile[];
}

interface RepoSaveConfirmModalProps {
  pending: RepoPendingSavePayload | null;
  saving?: boolean;
  onCancel: () => void;
  onConfirm: (updated: RepoPendingSavePayload) => Promise<void> | void;
}

export const RepoSaveConfirmModal: React.FC<RepoSaveConfirmModalProps> = ({
  pending,
  saving = false,
  onCancel,
  onConfirm,
}) => {
  const [files, setFiles] = useState<RepoPendingSaveFile[]>([]);
  const [branch, setBranch] = useState('');
  const [commitMessage, setCommitMessage] = useState('');

  useEffect(() => {
    if (pending) {
      setFiles(pending.files);
      setBranch(pending.branch || 'main');
      setCommitMessage(pending.commitMessage || 'chore: save generated code via BCAI');
    }
  }, [pending]);

  if (!pending) return null;

  const totalLines = files.reduce((sum, f) => sum + (f.code ? f.code.split('\n').length : 0), 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = files.map((f) => ({
      ...f,
      path: f.path.trim().replace(/^\/+/, ''),
    }));
    if (cleaned.some((f) => !f.path)) return;
    await onConfirm({
      ...pending,
      branch: branch.trim() || 'main',
      commitMessage: commitMessage.trim() || 'chore: save changes via BCAI',
      files: cleaned,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3">
      <div className="w-full max-w-xl rounded-xl border wb-border wb-panel shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-4 py-3 border-b wb-border">
          <div className="flex items-center gap-2 text-sm font-semibold wb-ink">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span>{pending.title || '保存到仓库前确认修改内容'}</span>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="p-1.5 rounded-lg wb-muted hover:wb-ink disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-4 space-y-3.5 text-xs">
          <div className="rounded-lg border wb-border wb-bg p-3 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-1.5 font-mono wb-ink">
              <GitBranch className="w-3.5 h-3.5 wb-accent-text shrink-0" />
              <span>目标仓库：{pending.repoFullName}</span>
            </div>
            <span className="wb-muted tabular-nums">
              共 {files.length} 个文件 · {totalLines} 行代码
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1 wb-muted">
              <span>提交分支 (Branch)</span>
              <input
                type="text"
                required
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className="h-9 px-2.5 rounded-lg border wb-border wb-bg text-xs font-mono wb-ink"
              />
            </label>
            <label className="sm:col-span-2 flex flex-col gap-1 wb-muted">
              <span>提交信息 (Commit Message)</span>
              <input
                type="text"
                required
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                className="h-9 px-2.5 rounded-lg border wb-border wb-bg text-xs wb-ink"
              />
            </label>
          </div>

          <div className="space-y-2">
            <div className="font-medium wb-muted">即将写入/更新的仓库文件列表：</div>
            <div className="max-h-56 overflow-y-auto space-y-2">
              {files.map((f, idx) => (
                <div key={idx} className="rounded-lg border wb-border wb-bg p-2.5 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <FileCode2 className="w-3.5 h-3.5 wb-accent-text shrink-0" />
                    <input
                      type="text"
                      required
                      value={f.path}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFiles((prev) => prev.map((item, i) => (i === idx ? { ...item, path: val } : item)));
                      }}
                      className="flex-1 h-8 px-2 rounded border wb-border wb-panel text-xs font-mono wb-ink"
                      placeholder="输入仓库文件路径，如 src/App.tsx"
                    />
                    <span className="text-[11px] wb-muted tabular-nums shrink-0">
                      {f.code.split('\n').length} 行
                    </span>
                  </div>
                  {files.length === 1 && (
                    <pre className="p-2 rounded border wb-border wb-panel text-[11px] font-mono wb-muted max-h-32 overflow-auto">
                      {f.code.slice(0, 600)}
                      {f.code.length > 600 ? '\n…' : ''}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t wb-border">
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="h-9 px-3.5 rounded-lg border wb-border wb-ink hover:opacity-80 disabled:opacity-40"
            >
              取消，暂不写入
            </button>
            <button
              type="submit"
              disabled={saving || files.length === 0}
              className="h-9 px-4 rounded-lg wb-accent font-medium disabled:opacity-50"
            >
              {saving ? '正在提交推送...' : `确认保存并推送 (${files.length} 个文件)`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
