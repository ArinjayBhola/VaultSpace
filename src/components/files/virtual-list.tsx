'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  defaultRangeExtractor,
  useWindowVirtualizer,
} from '@tanstack/react-virtual';
import { LoaderCircle } from 'lucide-react';

function useListGeometry() {
  const ref = useRef<HTMLElement | null>(null);
  const [geometry, setGeometry] = useState({
    top: 0,
    width: 0,
    minimum: 195,
    gap: 16,
  });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const next = {
          top: rect.top + window.scrollY,
          width: rect.width,
          minimum:
            parseFloat(style.getPropertyValue('--density-grid-min')) || 195,
          gap: parseFloat(style.getPropertyValue('--density-grid-gap')) || 16,
        };
        setGeometry((old) =>
          Object.keys(next).every(
            (key) =>
              old[key as keyof typeof old] === next[key as keyof typeof next],
          )
            ? old
            : next,
        );
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(node);
    const workspace = node.closest('main');
    if (workspace) observer.observe(workspace);
    window.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      cancelAnimationFrame(frame);
    };
  }, []);
  return { ref, ...geometry };
}

export function VirtualRows<T>({
  items,
  itemKey,
  estimateSize,
  children,
  className = '',
}: {
  items: T[];
  itemKey: (item: T, index: number) => string;
  estimateSize: (item: T, index: number) => number;
  children: (item: T, index: number) => ReactNode;
  className?: string;
}) {
  const { ref, top } = useListGeometry();
  const [focused, setFocused] = useState<number | null>(null);
  const virtual = useWindowVirtualizer({
    count: items.length,
    estimateSize: (index) => estimateSize(items[index], index),
    getItemKey: (index) => itemKey(items[index], index),
    overscan: 3,
    scrollMargin: top,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      return focused !== null &&
        focused < items.length &&
        !indexes.includes(focused)
        ? [...indexes, focused].sort((a, b) => a - b)
        : indexes;
    },
  });
  return (
    <div
      ref={(node) => {
        ref.current = node;
      }}
      className={className}
      data-virtual-list="true"
      onFocusCapture={(event) => {
        const row = (event.target as HTMLElement).closest<HTMLElement>(
          '[data-virtual-row]',
        );
        if (row) setFocused(Number(row.dataset.index));
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          setFocused(null);
      }}
      style={{
        position: 'relative',
        height: virtual.getTotalSize(),
        width: '100%',
      }}
    >
      {virtual.getVirtualItems().map((row) => (
        <div
          key={row.key}
          ref={virtual.measureElement}
          data-index={row.index}
          data-virtual-row="true"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            transform: `translateY(${row.start - top}px)`,
          }}
        >
          {children(items[row.index], row.index)}
        </div>
      ))}
    </div>
  );
}

export function VirtualGrid<T extends { id: string }>({
  items,
  className,
  children,
  estimateHeight = 280,
  minimumWidth,
}: {
  items: T[];
  className: string;
  children: (item: T, index: number) => ReactNode;
  estimateHeight?: number;
  minimumWidth?: number;
}) {
  const { ref, width, minimum, gap } = useListGeometry();
  const columns = Math.max(
    1,
    Math.floor((width + gap) / ((minimumWidth ?? minimum) + gap)),
  );
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += columns)
    rows.push(items.slice(index, index + columns));
  return (
    <div
      ref={(node) => {
        ref.current = node;
      }}
    >
      <VirtualRows
        items={rows}
        itemKey={(row) => row[0].id}
        estimateSize={() => estimateHeight + gap}
      >
        {(row, rowIndex) => (
          <div
            className={className}
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              paddingBottom: gap,
            }}
          >
            {row.map((item, column) =>
              children(item, rowIndex * columns + column),
            )}
          </div>
        )}
      </VirtualRows>
    </div>
  );
}

export function VirtualTableBody<T extends { id: string }>({
  items,
  columns,
  children,
}: {
  items: T[];
  columns: number;
  children: (item: T, index: number) => ReactNode;
}) {
  const { ref, top } = useListGeometry();
  const virtual = useWindowVirtualizer({
    count: items.length,
    estimateSize: () => 64,
    getItemKey: (index) => items[index].id,
    overscan: 5,
    scrollMargin: top,
  });
  const rows = virtual.getVirtualItems();
  const before = rows.length ? rows[0].start - top : 0;
  const after = rows.length
    ? virtual.getTotalSize() - (rows.at(-1)!.end - top)
    : 0;
  return (
    <tbody
      ref={(node) => {
        ref.current = node;
      }}
    >
      {before > 0 && (
        <tr aria-hidden="true">
          <td
            colSpan={columns}
            style={{ height: before, padding: 0, border: 0 }}
          />
        </tr>
      )}
      {rows.map((row) => (
        <MeasuredTableRow
          key={row.key}
          index={row.index}
          measure={virtual.measureElement}
        >
          {children(items[row.index], row.index)}
        </MeasuredTableRow>
      ))}
      {after > 0 && (
        <tr aria-hidden="true">
          <td
            colSpan={columns}
            style={{ height: after, padding: 0, border: 0 }}
          />
        </tr>
      )}
    </tbody>
  );
}

// The existing row keeps its table semantics and event handlers.
import { cloneElement, isValidElement, type ReactElement } from 'react';
function MeasuredTableRow({
  children,
  index,
  measure,
}: {
  children: ReactNode;
  index: number;
  measure: (node: HTMLTableRowElement | null) => void;
}) {
  return isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, {
        ref: measure,
        'data-index': index,
      })
    : null;
}

export function InfiniteLoader({
  hasMore,
  loading,
  error,
  load,
  disabled = false,
}: {
  hasMore: boolean;
  loading: boolean;
  error?: string;
  load: () => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const request = useCallback(() => {
    if (hasMore && !loading && !disabled && !error) load();
  }, [hasMore, loading, disabled, error, load]);
  useEffect(() => {
    const node = ref.current;
    if (!node || !hasMore || disabled || error) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) request();
      },
      { rootMargin: '350px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, disabled, error, request]);
  return (
    <div ref={ref} className="gallery-sentinel" aria-live="polite">
      {loading ? (
        <span role="status">
          <LoaderCircle size={16} className="vault-spinner" /> Loading 30 more…
        </span>
      ) : error ? (
        <>
          <span className="danger">{error}</span>
          <button className="btn" onClick={load} disabled={disabled}>
            Retry loading
          </button>
        </>
      ) : hasMore ? (
        <button className="btn" onClick={load} disabled={disabled}>
          Load 30 more
        </button>
      ) : null}
    </div>
  );
}
