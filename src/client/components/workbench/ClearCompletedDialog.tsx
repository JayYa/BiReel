import { errorMessage } from '../../api.js';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog';
import { AlertTriangle, ListX } from 'lucide-react';
import { useState } from 'react';
import { ButtonIcon } from '../ButtonIcon.js';

export interface ClearCompletedDialogProps {
  open: boolean;
  count: number;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function ClearCompletedDialog({ open, count, onClose, onConfirm }: ClearCompletedDialogProps) {
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setError(null);
    try {
      await onConfirm();
    } catch (err) {
      setError(errorMessage(err, '清除已完成任务失败'));
      throw err;
    }
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setError(null);
          onClose();
        }
      }}
      pendingAnnouncement="正在清除已完成任务"
    >
      <AlertDialogBackdrop />
      <AlertDialogContent>
        <div data-slot="stack">
          <AlertDialogTitle>清除已完成任务</AlertDialogTitle>
          <AlertDialogDescription>
            从列表中移除 {count} 个已完成的任务。本地的视频和字幕文件会保留。
          </AlertDialogDescription>
        </div>
        {error && (
          <p role="alert">
            <AlertTriangle aria-hidden="true" />
            {error}
          </p>
        )}
        <div data-slot="row">
          <AlertDialogClose>取消</AlertDialogClose>
          <AlertDialogClose data-variant="solid" value="confirm" action={confirm}>
            <ButtonIcon icon={ListX} />
            清除 {count} 个
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
