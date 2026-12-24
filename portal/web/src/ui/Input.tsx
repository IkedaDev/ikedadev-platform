import { Check, ChevronDown } from 'lucide-react';
import {
  Children,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';

interface BaseFieldProps {
  label?: string;
  error?: string;
  hint?: string;
  icon?: ReactNode;
  required?: boolean;
}

export interface InputProps
  extends BaseFieldProps,
    Omit<InputHTMLAttributes<HTMLInputElement>, 'required'> {}

export function Input({
  label,
  error,
  hint,
  icon,
  required,
  id,
  className = '',
  ...rest
}: InputProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;

  return (
    <div className="field">
      {label && (
        <label className="field-label" htmlFor={fieldId}>
          {label}
          {required && <span className="field-required">*</span>}
        </label>
      )}
      <div className="field-control">
        {icon && <span className="field-icon">{icon}</span>}
        <input
          id={fieldId}
          required={required}
          className={[
            'input',
            icon ? 'has-icon' : '',
            error ? 'is-error' : '',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
          aria-invalid={Boolean(error) || undefined}
          {...rest}
        />
      </div>
      {error ? (
        <span className="field-error">{error}</span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </div>
  );
}

interface ParsedSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return extractText(node.props.children);
  return '';
}

function parseSelectOptions(children: ReactNode, groupLabel?: string): ParsedSelectOption[] {
  const result: ParsedSelectOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === 'option') {
      const props = child.props as {
        value?: string | number;
        disabled?: boolean;
        children?: ReactNode;
      };
      const text = extractText(props.children).trim();
      const val = props.value !== undefined ? String(props.value) : text;
      result.push({
        value: val,
        label: text || val,
        disabled: Boolean(props.disabled),
        group: groupLabel,
      });
    } else if (child.type === 'optgroup') {
      const props = child.props as { label?: string; children?: ReactNode };
      result.push(...parseSelectOptions(props.children, props.label));
    } else {
      const props = child.props as { children?: ReactNode };
      if (props?.children) {
        result.push(...parseSelectOptions(props.children, groupLabel));
      }
    }
  });
  return result;
}

export interface SelectProps
  extends BaseFieldProps,
    Omit<SelectHTMLAttributes<HTMLSelectElement>, 'required' | 'size'> {
  children: ReactNode;
  size?: 'sm' | 'md';
}

export function Select({
  label,
  error,
  hint,
  icon,
  required,
  id,
  name,
  value,
  defaultValue,
  disabled,
  onChange,
  size = 'md',
  className = '',
  children,
  'aria-label': ariaLabel,
}: SelectProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const listboxId = `${fieldId}-listbox`;

  const options = useMemo(() => parseSelectOptions(children), [children]);
  const isControlled = value !== undefined;
  const [internalValue, setInternalValue] = useState<string>(() =>
    defaultValue !== undefined ? String(defaultValue) : (options[0]?.value ?? ''),
  );

  const currentValue = isControlled ? String(value ?? '') : internalValue;
  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === currentValue) ?? options[0] ?? null,
    [options, currentValue],
  );

  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    Math.max(
      0,
      options.findIndex((o) => o.value === currentValue),
    ),
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const closeDropdown = useCallback((restoreFocus = false) => {
    setIsOpen(false);
    if (restoreFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  // Capture-phase Escape so closing Select never closes an enclosing Drawer/Modal
  useEffect(() => {
    if (!isOpen) return;
    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDropdown(true);
      }
    };
    window.addEventListener('keydown', handleCaptureKeyDown, true);
    return () => window.removeEventListener('keydown', handleCaptureKeyDown, true);
  }, [isOpen, closeDropdown]);

  // Outside click closes dropdown
  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [isOpen, closeDropdown]);

  // Scroll active option into view when navigating via keyboard
  useEffect(() => {
    if (!isOpen) return;
    const el = optionRefs.current[activeIndex];
    el?.scrollIntoView({ block: 'nearest' });
  }, [isOpen, activeIndex]);

  const handleSelectOption = (opt: ParsedSelectOption) => {
    if (opt.disabled) return;
    if (!isControlled) {
      setInternalValue(opt.value);
    }
    if (onChange) {
      const syntheticEvent = {
        target: { value: opt.value, name: name ?? '' },
        currentTarget: { value: opt.value, name: name ?? '' },
      } as unknown as ChangeEvent<HTMLSelectElement>;
      onChange(syntheticEvent);
    }
    closeDropdown(true);
  };

  const openDropdown = () => {
    if (disabled) return;
    const idx = options.findIndex((o) => o.value === currentValue && !o.disabled);
    setActiveIndex(idx >= 0 ? idx : Math.max(0, options.findIndex((o) => !o.disabled)));
    setIsOpen(true);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openDropdown();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => {
        for (let step = 1; step <= options.length; step++) {
          const next = (prev + step) % options.length;
          if (!options[next]?.disabled) return next;
        }
        return prev;
      });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => {
        for (let step = 1; step <= options.length; step++) {
          const next = (prev - step + options.length) % options.length;
          if (!options[next]?.disabled) return next;
        }
        return prev;
      });
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const chosen = options[activeIndex];
      if (chosen && !chosen.disabled) {
        handleSelectOption(chosen);
      }
    } else if (e.key === 'Tab') {
      closeDropdown(false);
    }
  };

  const isPlaceholderSelected = selectedOption?.value === '' && Boolean(selectedOption?.label);
  const isCompactInline = size === 'sm' && !label && !error && !hint;

  return (
    <div className={isCompactInline ? 'field-inline' : 'field'} ref={containerRef}>
      {label && (
        <label className="field-label" htmlFor={fieldId}>
          {label}
          {required && <span className="field-required">*</span>}
        </label>
      )}
      <div className="kropy-select-wrap">
        {icon && <span className="field-icon">{icon}</span>}
        {name && <input type="hidden" name={name} value={currentValue} />}
        <button
          ref={triggerRef}
          id={fieldId}
          type="button"
          role="combobox"
          disabled={disabled}
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-controls={listboxId}
          aria-label={ariaLabel}
          aria-required={required || undefined}
          aria-invalid={Boolean(error) || undefined}
          className={[
            'kropy-select-trigger',
            size === 'sm' ? 'kropy-select-sm' : '',
            icon ? 'has-icon' : '',
            isOpen ? 'is-open' : '',
            error ? 'is-error' : '',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => (isOpen ? closeDropdown(false) : openDropdown())}
          onKeyDown={handleKeyDown}
        >
          <span
            className={`kropy-select-value ${isPlaceholderSelected ? 'is-placeholder' : ''}`}
          >
            {selectedOption ? selectedOption.label : 'Seleccionar...'}
          </span>
          <ChevronDown
            size={15}
            className={`kropy-select-chevron ${isOpen ? 'is-open' : ''}`}
            aria-hidden="true"
          />
        </button>

        {isOpen && (
          <div id={listboxId} role="listbox" className="kropy-select-popover">
            {options.length === 0 ? (
              <div className="kropy-select-empty">Sin opciones disponibles</div>
            ) : (
              options.map((opt, idx) => {
                const isSelected = opt.value === currentValue;
                const isActive = idx === activeIndex;
                const showGroupHeader =
                  opt.group && (idx === 0 || options[idx - 1]?.group !== opt.group);

                return (
                  <div key={`${opt.value}-${idx}`}>
                    {showGroupHeader && (
                      <div className="kropy-select-group-label">{opt.group}</div>
                    )}
                    <button
                      ref={(el) => {
                        optionRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      disabled={opt.disabled}
                      aria-selected={isSelected}
                      className={[
                        'kropy-select-option',
                        isSelected ? 'is-selected' : '',
                        isActive ? 'is-active' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectOption(opt)}
                    >
                      <span className="kropy-select-option-label">{opt.label}</span>
                      {isSelected && (
                        <Check size={14} className="kropy-select-option-check" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
      {error ? (
        <span className="field-error">{error}</span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </div>
  );
}

export interface TextareaProps
  extends Omit<BaseFieldProps, 'icon'>,
    Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'required'> {}

export function Textarea({
  label,
  error,
  hint,
  required,
  id,
  className = '',
  ...rest
}: TextareaProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;

  return (
    <div className="field">
      {label && (
        <label className="field-label" htmlFor={fieldId}>
          {label}
          {required && <span className="field-required">*</span>}
        </label>
      )}
      <textarea
        id={fieldId}
        required={required}
        className={['textarea', error ? 'is-error' : '', className].filter(Boolean).join(' ')}
        aria-invalid={Boolean(error) || undefined}
        {...rest}
      />
      {error ? (
        <span className="field-error">{error}</span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </div>
  );
}
