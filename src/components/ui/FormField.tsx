import React from 'react';

export interface FormFieldProps {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
  className?: string;
}

/**
 * Accessible form field container pairing a label, control slot, helper hint, and inline validation message.
 */
export function FormField({
  id,
  label,
  required = false,
  hint,
  error,
  children,
  className = '',
}: FormFieldProps) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <label
        htmlFor={id}
        className="block text-xs font-medium text-[var(--text-primary)]"
      >
        {label}
        {required && (
          <span className="ml-1 text-rose-600 dark:text-rose-400" aria-hidden="true">
            *
          </span>
        )}
      </label>
      {children}
      {error ? (
        <p role="alert" className="text-[11px] text-rose-600 dark:text-rose-400 leading-snug">
          {error}
        </p>
      ) : hint ? (
        <p className="text-[11px] text-[var(--text-muted)] leading-snug">{hint}</p>
      ) : null}
    </div>
  );
}
