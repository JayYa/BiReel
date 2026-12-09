import { LoaderCircle, type LucideIcon } from 'lucide-react';

export function ButtonIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span data-slot="button-icon" aria-hidden="true">
      <Icon data-show="idle" />
      <LoaderCircle data-show="pending" />
    </span>
  );
}
