import React from 'react';

export const TableSkeleton: React.FC<{ rows?: number; cols?: number }> = ({
  rows = 6,
  cols = 4,
}) => (
  <div className="divide-y divide-gray-200" aria-busy="true" aria-label="Loading emails">
    {Array.from({ length: rows }).map((_, rowIdx) => (
      <div key={rowIdx} className="grid grid-cols-12 items-center gap-4 px-5 py-3.5">
        {Array.from({ length: cols }).map((__, colIdx) => {
          const span = colIdx === 0 ? 'col-span-3' : colIdx === 1 ? 'col-span-4' : 'col-span-2';
          return (
            <div key={colIdx} className={span}>
              <div className="h-4 animate-pulse rounded bg-gray-200" />
            </div>
          );
        })}
      </div>
    ))}
  </div>
);
