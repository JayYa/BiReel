import { errorMessage } from '../../api.js';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog';
import { Checkbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Job } from '../../../shared/types.js';
import { ButtonIcon } from '../ButtonIcon.js';

type ConfirmDelete = (options: { deleteFiles: boolean }) => void | Promise<void>;

export interface DeleteJobDialogProps {
  job: Job | null;
  onClose: () => void;
  onConfirm: ConfirmDelete;
}

export function DeleteJobDialog({ job, onClose, onConfirm }: DeleteJobDialogProps) {
  const [shownJob, setShownJob] = useState(job);
  if (job && job !== shownJob) {
    setShownJob(job);
  }
  const target = job ?? shownJob;

  return (
    <AlertDialog
      open={job !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      pendingAnnouncement="正在删除任务记录"
    >
      <AlertDialogBackdrop />
      <AlertDialogContent>
        {(state) =>
          target && <DeleteJobDialogBody key={target.id} job={target} pending={state.pending} onConfirm={onConfirm} />
        }
      </AlertDialogContent>
    </AlertDialog>
  );
}

function DeleteJobDialogBody({ job, pending, onConfirm }: { job: Job; pending: boolean; onConfirm: ConfirmDelete }) {
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const confirmDelete = async () => {
    setDeleteError(null);
    try {
      await onConfirm({ deleteFiles });
    } catch (err) {
      setDeleteError(errorMessage(err, '删除任务记录失败'));
      throw err;
    }
  };

  return (
    <>
      <div data-slot="stack">
        <AlertDialogTitle>删除任务记录</AlertDialogTitle>
        <AlertDialogDescription>
          确定要删除任务「<strong>{job.title}</strong>」吗？默认仅删除历史记录，保留本地磁盘上的视频与字幕文件。
        </AlertDialogDescription>
      </div>

      <Field>
        <Checkbox
          checked={deleteFiles}
          onCheckedChange={(checked) => setDeleteFiles(checked === true)}
          disabled={pending}
        >
          <CheckboxIndicator />
        </Checkbox>
        <div data-slot="stack">
          <FieldLabel>同时删除本地文件夹</FieldLabel>
          <FieldDescription>
            勾选后将永久删除该文件夹内的视频与所有字幕文件，且无法恢复。
            {job.output.videoFolder && <code>{job.output.videoFolder}</code>}
          </FieldDescription>
        </div>
      </Field>

      {deleteError && (
        <p role="alert">
          <AlertTriangle />
          {deleteError}
        </p>
      )}

      <div data-slot="row">
        <AlertDialogClose>取消</AlertDialogClose>
        <AlertDialogClose data-variant="destructive" value="confirm" action={confirmDelete}>
          <ButtonIcon icon={Trash2} />
          确认删除
        </AlertDialogClose>
      </div>
    </>
  );
}
