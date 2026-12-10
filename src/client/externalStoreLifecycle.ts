import { useEffect, useState, useSyncExternalStore } from 'react';

interface Disposable {
  dispose: () => void;
}

interface ActiveInstance<Key, Instance extends Disposable> {
  key: Key;
  instance: Instance;
}

function createInstanceHolder<Key, Instance extends Disposable>() {
  const listeners = new Set<() => void>();
  let current: ActiveInstance<Key, Instance> | null = null;
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connect: (key: Key, create: (key: Key) => Instance): (() => void) => {
      const instance = create(key);
      current = { key, instance };
      for (const listener of listeners) listener();
      return () => instance.dispose();
    },
  };
}

export function useExternalStoreLifecycle<Key, Instance extends Disposable>(
  key: Key,
  create: (key: Key) => Instance,
): Instance | null {
  const [holder] = useState(createInstanceHolder<Key, Instance>);
  useEffect(() => holder.connect(key, create), [holder, key, create]);
  const active = useSyncExternalStore(holder.subscribe, holder.getSnapshot);
  return active?.key === key ? active.instance : null;
}
