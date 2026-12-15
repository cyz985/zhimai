/** 骨架阶段通用提示条：说明哪些能力尚未接入，避免误解为可用功能 */
export default function SkeletonNotice({ children }: { children: string }) {
  return (
    <div className="mb-6 flex items-start gap-2.5 rounded-lg border border-accent/25 bg-accent/[0.06] px-4 py-3">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" className="mt-0.5 shrink-0" aria-hidden="true">
        <circle cx="8" cy="8" r="6.5" stroke="#C4703C" strokeWidth="1.3" />
        <path d="M8 7v4" stroke="#C4703C" strokeWidth="1.4" strokeLinecap="round" />
        <circle cx="8" cy="4.9" r="0.85" fill="#C4703C" />
      </svg>
      <p className="text-body text-accent">{children}</p>
    </div>
  )
}
