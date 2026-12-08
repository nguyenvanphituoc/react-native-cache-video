import type {
  MemoryCacheDelegate,
  MemoryCachePolicyInterface,
} from '../types/type';

import { SECOND_CHANCE_TO_COUNT } from '../Utils/constants';
import {
  isNull,
  mergeLargerNumber,
  mergeWithCustomCondition,
} from '../Utils/util';
import { bumpGeneration, isEvictable } from '../Libs/pinGenerationGuard';
/**
 *
- LRU (Least Recently Used): The least recently used item is evicted. This policy is often used to keep recently accessed items in the cache.
- LFU (Least Frequently Used): The least frequently used item is evicted. This policy is based on the number of accesses to each item.
- LFUSize (Least Frequently Used by Size): The least frequently used item is evicted. This bases the eviction check on cache directory size in MB.
- FIFO (First-In-First-Out): The first item added to the cache is the first one to be evicted. This is a straightforward and easy-to-implement policy.
- Random Replacement: A random item is selected for eviction. This policy does not consider access patterns and can lead to uneven cache performance.
- MRU (Most Recently Used): The most recently used item is evicted. In contrast to LRU, MRU keeps the most recent item in the cache.
- Second-Chance or Clock: Similar to the Second-Chance page replacement algorithm, this policy gives items a second chance before evicting them based on a reference bit.
 */
// LFU (Least Frequently Used) replacement policy
export class LFUPolicy implements MemoryCachePolicyInterface {
  private referenceBit: { [key in string]: number };
  private capacity: number;

  constructor(capacity: number) {
    this.referenceBit = {} as {
      [key in string]: number;
    };
    this.capacity = capacity;
  }

  clear(): void {
    this.referenceBit = {};
  }

  removeEntry(key: string): void {
    delete this.referenceBit[key];
  }

  onAccess(cache: Map<string, any>, key: string) {
    // Update access frequency for the item
    const value = cache.get(key);
    if (value) {
      // mixed with LRU
      cache.delete(key);
      cache.set(key, value);
    }

    // access to url, count it if need or give it a chance to be counted
    this.referenceBit[key] = isNull(this.referenceBit[key])
      ? SECOND_CHANCE_TO_COUNT
      : this.referenceBit[key]! + 1;
  }

  // `triggerKey` is the key being read (held) or inserted (not held yet). It is
  // never evicted, and neither is a pinned or downloading key. When nothing else
  // can go, the cache stays over capacity until a later read or insert.
  onEvict(
    cache: Map<string, any>,
    delegate?: MemoryCacheDelegate<any>,
    triggerKey?: string
  ) {
    // `put` calls this before it inserts, so a new key needs one free slot.
    const incoming = triggerKey !== undefined && !cache.has(triggerKey) ? 1 : 0;

    while (cache.size + incoming > this.capacity) {
      const victim = this.findVictim(cache, triggerKey);
      if (victim === undefined) {
        return;
      }

      const value = cache.get(victim);
      // before the unlink, so a write still in flight for it is discarded
      bumpGeneration(victim);
      cache.delete(victim);
      delete this.referenceBit[victim];
      delegate && delegate.didEvictHandler(victim, value);
    }
  }

  private findVictim(
    cache: Map<string, any>,
    triggerKey?: string
  ): string | undefined {
    // Evict the item with the lowest access frequency
    const canGo = (key: string) => key !== triggerKey && isEvictable(key);
    let minFreq = Number.MAX_VALUE;
    let lfuKey: string | undefined;

    for (const key in this.referenceBit) {
      if (!cache.has(key)) {
        // Only consider keys that actually exist in the cache
        delete this.referenceBit[key]; // Clean up stale reference
        continue;
      }

      const freq = this.referenceBit[key];
      // A zero count is a new entry that has not been counted yet
      if (freq && freq < minFreq && canGo(key)) {
        minFreq = freq;
        lfuKey = key;
      }
    }

    // Nothing counted: evict the oldest by access or insertion order
    return lfuKey ?? Array.from(cache.keys()).find(canGo);
  }
  //
  get dataSource(): { [key in string]: number } {
    return this.referenceBit;
  }

  set dataSource(data: { [key in string]: number }) {
    const newDataSource = mergeWithCustomCondition(
      this.referenceBit,
      data,
      mergeLargerNumber
    );
    this.referenceBit = newDataSource;
  }
}
