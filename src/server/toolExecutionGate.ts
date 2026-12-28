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

  async tryUpdate(): Promise<'stage' | 'update' | (() => void)> {
    if (this.updating) return 'update';
    if (this.submissions.size || !this.hasActiveStage) return 'stage';
    this.updating = true;
    let granted = false;
    try {
      if (await this.hasActiveStage()) return 'stage';
      granted = true;
      return () => {
        this.updating = false;
      };
    } finally {
      if (!granted) this.updating = false;
    }
  }
}
