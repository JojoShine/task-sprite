import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { CaretDown, Check } from "@phosphor-icons/react";

type Option = { value: string; label: string };
type Props = {
  label: string;
  options: Option[];
  value?: string;
  onChange?: (value: string) => void;
  name?: string;
  defaultValue?: string;
};

export function LibrarySelect({ label, options, value, onChange, name, defaultValue = "" }: Props) {
  const [localValue, setLocalValue] = useState(defaultValue);
  const [active, setActive] = useState<number | null>(null);
  const [position, setPosition] = useState<CSSProperties>();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const menuId = useId();
  const selected = Math.max(0, options.findIndex((option) => option.value === (value ?? localValue)));
  const open = active !== null && options.length > 0;
  const highlighted = Math.min(active ?? selected, options.length - 1);

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const button = trigger.current;
    function placeMenu() {
      const rect = button.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const opensUp = below < Math.min(208, options.length * 28 + 10) && above > below;
      setPosition({
        left: rect.left,
        width: rect.width,
        maxHeight: Math.min(208, opensUp ? above : below),
        ...(opensUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
      });
    }
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setActive(null);
    }
    placeMenu();
    document.addEventListener("pointerdown", closeOutside);
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [open, options.length]);

  useLayoutEffect(() => {
    if (open) menu.current?.children[highlighted]?.scrollIntoView?.({ block: "nearest" });
  }, [open, highlighted]);

  function choose(index: number) {
    const option = options[index];
    if (!option) return;
    if (value === undefined) setLocalValue(option.value);
    if (index !== selected) onChange?.(option.value);
    setActive(null);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case "ArrowDown":
        setActive(open ? Math.min(highlighted + 1, options.length - 1) : selected);
        break;
      case "ArrowUp":
        setActive(open ? Math.max(highlighted - 1, 0) : selected);
        break;
      case "Home":
        setActive(0);
        break;
      case "End":
        setActive(options.length - 1);
        break;
      case "Enter":
      case " ":
        if (open) choose(highlighted);
        else setActive(selected);
        break;
      case "Escape":
        if (!open) return;
        event.stopPropagation();
        setActive(null);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return (
    <span className="library-select" ref={root}>
      {name && <input type="hidden" name={name} value={options[selected]?.value ?? ""} />}
      <button
        type="button"
        role="combobox"
        ref={trigger}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-activedescendant={open ? menuId + "-" + highlighted : undefined}
        disabled={options.length === 0}
        onClick={(event) => {
          event.currentTarget.focus();
          setActive(open ? null : selected);
        }}
        onBlur={() => setActive(null)}
        onKeyDown={onKeyDown}
      >
        <span>{options[selected]?.label}</span>
        <CaretDown size={12} weight="bold" aria-hidden="true" />
      </button>
      {open && (
        <span className="library-select-menu" id={menuId} role="listbox" aria-label={label} ref={menu} style={position}>
          {options.map((option, index) => (
            <span
              className={index === highlighted ? "is-highlighted" : undefined}
              id={menuId + "-" + index}
              key={option.value}
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span>{option.label}</span>
              {index === selected && <Check size={13} weight="bold" aria-hidden="true" />}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
