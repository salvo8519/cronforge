import React, { createContext, useContext, useEffect, useState } from 'react';

export type TableDensity = 'comfortable' | 'compact';

interface TableDensityContextValue {
  density: TableDensity;
  setDensity: (density: TableDensity) => void;
}

const TableDensityContext = createContext<TableDensityContextValue | null>(null);

export function TableDensityProvider({ children }: { children: React.ReactNode }) {
  const [density, setDensityState] = useState<TableDensity>(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem('cf_density') : null;
    return saved === 'compact' ? 'compact' : 'comfortable';
  });

  useEffect(() => {
    document.documentElement.dataset.tableDensity = density;
  }, [density]);

  const setDensity = (next: TableDensity) => {
    setDensityState(next);
    window.localStorage.setItem('cf_density', next);
  };

  return (
    <TableDensityContext.Provider value={{ density, setDensity }}>
      {children}
    </TableDensityContext.Provider>
  );
}

export function useTableDensity(): TableDensityContextValue {
  const ctx = useContext(TableDensityContext);
  if (!ctx) throw new Error('useTableDensity must be used inside TableDensityProvider');
  return ctx;
}
