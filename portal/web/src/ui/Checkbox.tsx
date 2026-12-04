import { Check } from 'lucide-react';
import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'children'> {
  label?: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  wrapperClassName?: string;
}

export function Checkbox({
  label,
  description,
  children,
  id,
  className = '',
  wrapperClassName = '',
  disabled,
  checked,
  ...rest
}: CheckboxProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const content = children ?? label;

  return (
    <label
      htmlFor={inputId}
      className={[
        'kropy-checkbox',
        disabled ? 'is-disabled' : '',
        wrapperClassName,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <input
        id={inputId}
        type="checkbox"
        disabled={disabled}
        checked={checked}
        className={['kropy-check-input', className].filter(Boolean).join(' ')}
        {...rest}
      />
      <span className="kropy-checkbox-box" aria-hidden="true">
        <Check size={12} strokeWidth={3} className="kropy-checkbox-icon" />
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
