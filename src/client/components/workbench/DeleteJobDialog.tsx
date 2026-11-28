import { AlertTriangle, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Job } from '../../../shared/types.js';

export interface DeleteJobDialogProps {
  job: Job;
  onClose: () => void;
  onConfirm: (options: { deleteFiles: boolean }) => void | Promise<void>;
}

export function DeleteJobDialog({ job: deleteTargetJob, onClose, onConfirm }: DeleteJobDialogProps) {
  const [deleteWithFiles, setDeleteWithFiles] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deleteSubmitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [deleteSubmitting, onClose]);

  const closeDeleteDialog = () => {
    if (deleteSubmitting) {
      return;
    }
    onClose();
  };

  const handleConfirmDelete = async () => {
    setDeleteSubmitting(true);
    setDeleteError(null);
    try {
      await onConfirm({ deleteFiles: deleteWithFiles });
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : '删除任务记录失败');
      setDeleteSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          closeDeleteDialog();
        }
      }}
    >
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-job-dialog-title"
      >
        <div className="modal-header">
          <h2 id="delete-job-dialog-title" className="modal-title">
            删除任务记录
          </h2>
        </div>

        <div className="modal-body">
          <p className="modal-desc">
            确定要删除任务「<strong>{deleteTargetJob.title}</strong>」吗？
            默认仅删除历史记录，保留本地磁盘上的视频与字幕文件。
          </p>

          <label className="modal-checkbox-row" htmlFor="delete-job-files-checkbox">
            <input
              id="delete-job-files-checkbox"
              type="checkbox"
              checked={deleteWithFiles}
              onChange={(e) => setDeleteWithFiles(e.target.checked)}
              disabled={deleteSubmitting}
            />
            <span className="modal-checkbox-text">
              <span className="modal-checkbox-label">同时删除本地文件夹</span>
              {deleteTargetJob.output.videoFolder && (
                <span className="modal-checkbox-path mono">
                  {deleteTargetJob.output.videoFolder}
                </span>
              )}
            </span>
          </label>

          {deleteWithFiles && (
            <div className="inline-feedback inline-feedback-error modal-warning" role="alert">
              <AlertTriangle size={15} />
              <span>勾选后将永久删除该文件夹内的视频与所有字幕文件，且无法恢复。</span>
            </div>
          )}

          {deleteError && (
            <div className="inline-feedback inline-feedback-error" role="alert">
              <AlertTriangle size={15} />
              <span>{deleteError}</span>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeDeleteDialog}
            disabled={deleteSubmitting}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => void handleConfirmDelete()}
            disabled={deleteSubmitting}
          >
            {deleteSubmitting ? (
              <>
                <Loader2 size={14} className="spin" />
                删除中…
              </>
            ) : (
              <>
                <Trash2 size={14} />
                确认删除
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
