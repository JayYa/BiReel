type UpdatePermit = { kind: 'granted'; release: () => void } | { kind: 'stage' } | { kind: 'update' };

export class ToolExecutionGate {
  private hasActiveStage?: () => Promise<boolean>;
  private readonly submissions = new Set<symbol>();
  private updating = false;

  registerStages(hasActiveStage: () => Promise<boolean>) {
    this.hasActiveStage = hasActiveStage;
  }

  trySubmit() {
    if (this.updating) return undefined;
    const token = Symbol();
    this.submissions.add(token);
    return () => {
      this.submissions.delete(token);
    };
  }

  async tryUpdate(): Promise<UpdatePermit> {
    if (this.updating) return { kind: 'update' };
    if (!this.hasActiveStage) throw new Error('Missing tool stage registration');
    if (this.submissions.size) return { kind: 'stage' };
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
