import React from 'react';

interface FieldWrapperProps {
  label?: string;
  htmlFor?: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}

const FieldWrapper: React.FC<FieldWrapperProps> = ({ label, htmlFor, error, hint, children }) => (
  <div className="space-y-1">
    {label && (
      <label htmlFor={htmlFor} className="block text-sm font-medium text-gray-700">
        {label}
      </label>
    )}
    {children}
    {error ? (
      <p className="text-xs text-red-600" role="alert">
        {error}
      </p>
    ) : hint ? (
      <p className="text-xs text-gray-500">{hint}</p>
    ) : null}
  </div>
);

const BASE_CONTROL =
  'block w-full rounded-md border bg-white px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 transition-colors focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:bg-gray-50 disabled:text-gray-500';

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Input: React.FC<InputProps> = ({ label, error, hint, id, className = '', ...props }) => (
  <FieldWrapper label={label} htmlFor={id} error={error} hint={hint}>
    <input
      id={id}
      className={`${BASE_CONTROL} ${error ? 'border-red-400' : 'border-gray-300'} ${className}`}
      {...props}
    />
  </FieldWrapper>
);

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Textarea: React.FC<TextareaProps> = ({
  label,
  error,
  hint,
  id,
  className = '',
  ...props
}) => (
  <FieldWrapper label={label} htmlFor={id} error={error} hint={hint}>
    <textarea
      id={id}
      className={`${BASE_CONTROL} ${error ? 'border-red-400' : 'border-gray-300'} ${className}`}
      {...props}
    />
  </FieldWrapper>
);

export interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export const Select: React.FC<SelectProps> = ({
  label,
  error,
  hint,
  id,
  className = '',
  children,
  ...props
}) => (
  <FieldWrapper label={label} htmlFor={id} error={error} hint={hint}>
    <select
      id={id}
      className={`${BASE_CONTROL} ${error ? 'border-red-400' : 'border-gray-300'} ${className}`}
      {...props}
    >
      {children}
    </select>
  </FieldWrapper>
);
