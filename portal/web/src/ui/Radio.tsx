import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

export interface RadioProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'children'> {
  label?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  wrapperClassName?: string;
}

export function Radio({
  label,
  description,
  children,
  id,
  className = '',
  wrapperClassName = '',
  disabled,
  checked,
  ...rest
}: RadioProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const content = children ?? label;

  return (
    <label
      htmlFor={inputId}
      className={[
        'kropy-radio',
        disabled ? 'is-disabled' : '',
        wrapperClassName,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <input
        id={inputId}
        type="radio"
        disabled={disabled}
        checked={checked}
        className={['kropy-check-input', className].filter(Boolean).join(' ')}
        {...rest}
      />
      <span className="kropy-radio-circle" aria-hidden="true">
        <span className="kropy-radio-dot" />
      </span>
      {(content || description) && (
        <span className="kropy-check-content">
          {content && <span className="kropy-check-label">{content}</span>}
          {description && <span className="kropy-check-description">{description}</span>}
        </span>
      )}
    </label>
  );
}
