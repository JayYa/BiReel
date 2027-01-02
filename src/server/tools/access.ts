import { CodedError } from '../codedError.js';
export class ToolUpdateInProgressError extends CodedError<'TOOL_UPDATE_IN_PROGRESS'> {
  constructor() {
    super('TOOL_UPDATE_IN_PROGRESS', '工具正在更新中，请等待更新完成后再启动任务。');
  }
}
type UpdatePermit = { kind: 'granted'; release: () => void } | { kind: 'stage' } | { kind: 'update' };

export class ToolAccess {
  private submissions = 0;
  private updating = false;
  private readonly hasActiveStage: () => Promise<boolean>;
  constructor(hasActiveStage: () => Promise<boolean> = async () => false) {
    this.hasActiveStage = hasActiveStage;
  }
  async withToolStageAccess<T>(work: () => Promise<T>): Promise<T> {
    if (this.updating) throw new ToolUpdateInProgressError();
    this.submissions++;
    try {
      return await work();
    } finally {
      this.submissions--;
    }
  }
  async tryUpdate(): Promise<UpdatePermit> {
    if (this.updating) return { kind: 'update' };
    if (this.submissions) return { kind: 'stage' };
    this.updating = true;
    let granted = false;
    try {
      if (await this.hasActiveStage()) return { kind: 'stage' };
      granted = true;
      return {
        kind: 'granted',
        release: () => {
          if (!granted) return;
          granted = false;
          this.updating = false;
        },
      };
    } finally {
      if (!granted) this.updating = false;
    }
  }
}
