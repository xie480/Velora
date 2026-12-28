import { useEffect, type RefObject } from "react";

const running = new WeakMap<HTMLElement, Animation[]>();
export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function enterTheatreScene(element: HTMLElement, previousTitle?: DOMRect | null): () => void {
  const animations: Animation[] = [];
  running.get(element)?.forEach((animation) => animation.cancel());
  if (!reducedMotion()) {
    const title = element.querySelector<HTMLElement>(".theatre-story-title");
    if (title && previousTitle && previousTitle.width && previousTitle.height) {
      const next = title.getBoundingClientRect();
      if (next.width && next.height) {
        animations.push(title.animate([
          { transform: `translate(${previousTitle.left - next.left}px, ${previousTitle.top - next.top}px) scale(${Math.min(2.5, previousTitle.height / next.height)})`, opacity: 0.45 },
          { transform: "translate(0, 0) scale(1)", opacity: 1 },
        ], { duration: 650, easing: "cubic-bezier(.22,1,.36,1)" }));
      }
    } else if (title) {
      animations.push(title.animate([{ opacity: 0.3, transform: "translateY(18px)" }, { opacity: 1, transform: "none" }], { duration: 540, easing: "cubic-bezier(.22,1,.36,1)" }));
    }
    // Keep page ancestors untransformed: fixed dialogs must remain viewport-bound.
    element.querySelectorAll<HTMLElement>("h2, .story-folio, .workflow-stages, .workflow-stage-mobile").forEach((part, index) => {
      if (index > 5) return;
      animations.push(part.animate([{ opacity: 0.35, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }], { duration: 470, delay: index * 28, easing: "cubic-bezier(.22,1,.36,1)" }));
    });
  }
  running.set(element, animations);
  return () => animations.forEach((animation) => animation.cancel());
}

export function useTheatreReveals(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    if (!active || !ref.current || reducedMotion()) return;
    const animations: Animation[] = [];
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const element = entry.target as HTMLElement;
        if (element.dataset.revealed) continue;
        element.dataset.revealed = "true";
        const page = element.dataset.reveal === "page";
        animations.push(element.animate([
          { opacity: 0.12, transform: page ? "perspective(1000px) rotateY(-8deg) translateX(28px)" : "translateY(28px)" },
          { opacity: 1, transform: "none" },
        ], { duration: page ? 900 : 700, delay: Number(element.dataset.delay ?? 0), easing: "cubic-bezier(.22,1,.36,1)" }));
        observer.unobserve(element);
      }
    }, { threshold: 0.12 });
    ref.current.querySelectorAll<HTMLElement>("[data-reveal]").forEach((element) => observer.observe(element));
    return () => { observer.disconnect(); animations.forEach((animation) => animation.cancel()); };
  }, [ref, active]);
}
