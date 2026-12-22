import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

/** Room kept between a menu and the edge of the window. */
const EDGE = 8;

/** Lines an open menu up with the left of its button, and shifts it when it would leave the window. */
export function useMenuInWindow(open: boolean, wrap: RefObject<HTMLElement | null>, menu: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!wrap.current || !menu.current) return;
      const from = wrap.current.getBoundingClientRect().left;
      const max = document.documentElement.clientWidth - menu.current.offsetWidth - EDGE;
      menu.current.style.left = `${Math.max(EDGE, Math.min(from, max)) - from}px`;
    };
    place();
    // The bar moves when the window is resized, and when someone arrives or leaves.
    const watch = new ResizeObserver(place);
    watch.observe(document.documentElement);
    if (wrap.current?.parentElement) watch.observe(wrap.current.parentElement);
    return () => watch.disconnect();
  }, [open, wrap, menu]);
}

/**
 * A button of the top bar and the menu it opens, right under it. The button is on the left or on the right
 * depending on where the document is shown (alone, or in the app's pages column): the menu follows it, and
 * never leaves the window.
 */
export function TopMenu({
  button,
  className,
  label,
  children,
}: {
  button: (open: boolean, toggle: () => void) => ReactNode;
  className: string;
  label: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useMenuInWindow(open, wrap, menu);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    // A click in the app around this frame.
    const onBlur = () => setOpen(false);
    addEventListener("pointerdown", onDown, true);
    addEventListener("keydown", onKey);
    addEventListener("blur", onBlur);
    return () => {
      removeEventListener("pointerdown", onDown, true);
      removeEventListener("keydown", onKey);
      removeEventListener("blur", onBlur);
    };
  }, [open]);

  return (
    <div className="top-menu" ref={wrap}>
      {button(open, () => setOpen(!open))}
      {open && (
        <div className={`menu ${className}`} ref={menu} role="dialog" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
