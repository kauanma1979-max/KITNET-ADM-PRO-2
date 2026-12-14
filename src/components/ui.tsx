import React, { useEffect } from 'react';
import { X } from 'lucide-react';

export const UI_INPUT =
  'w-full h-10 px-3 text-sm bg-white dark:bg-[#0E1A24] text-[#172A3A] dark:text-[#EFF2EF] placeholder:text-[#687783] dark:placeholder:text-[#8698A6] border border-[#CBD1C9] dark:border-[#324C61] rounded-lg focus:outline-none focus:border-[#172A3A] dark:focus:border-[#CFA262]';

export const UI_SELECT =
  'h-10 px-3 text-sm bg-white dark:bg-[#0E1A24] text-[#172A3A] dark:text-[#EFF2EF] border border-[#CBD1C9] dark:border-[#324C61] rounded-lg focus:outline-none focus:border-[#172A3A] dark:focus:border-[#CFA262]';

export const UI_TEXTAREA =
  'w-full px-3 py-2 text-sm bg-white dark:bg-[#0E1A24] text-[#172A3A] dark:text-[#EFF2EF] placeholder:text-[#687783] dark:placeholder:text-[#8698A6] border border-[#CBD1C9] dark:border-[#324C61] rounded-lg focus:outline-none focus:border-[#172A3A] dark:focus:border-[#CFA262]';

export const UI_LABEL =
  'block text-xs font-medium text-[#263F50] dark:text-[#B7C4CE] mb-1.5';

export const UI_BTN_PRIMARY =
  'inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#172A3A] hover:bg-[#263F50] dark:bg-[#B78A4A] dark:text-[#0C151D] dark:hover:bg-[#CFA262] disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer';

export const UI_BTN_SECONDARY =
  'inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium text-[#172A3A] dark:text-[#EFF2EF] bg-white dark:bg-[#172937] border border-[#CBD1C9] dark:border-[#324C61] hover:bg-[#F3F4F1] dark:hover:bg-[#1E3446] disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer';

export const UI_BTN_DANGER =
  'inline-flex items-center justify-center gap-2 h-10 px-4 text-sm font-medium text-white bg-[#C65C55] hover:bg-[#B04B44] disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer';

export const UI_BTN_GHOST =
  'inline-flex items-center justify-center gap-1.5 h-9 px-3 text-xs font-medium text-[#435666] dark:text-[#B7C4CE] hover:text-[#172A3A] dark:hover:text-white hover:bg-[#F3F4F1] dark:hover:bg-[#172937] rounded-lg whitespace-nowrap shrink-0 cursor-pointer';

export const BrandMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => (
  <svg
    viewBox="0 0 36 36"
    fill="none"
    aria-hidden="true"
    className={className}
  >
    <rect width="36" height="36" rx="8" fill="#172A3A" />
    <path
      d="M9 26V13.5L18 8L27 13.5V26"
      stroke="#FFFFFF"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M7.5 26H28.5" stroke="#B78A4A" strokeWidth="2" strokeLinecap="round" />
    <rect x="14.5" y="16" width="3" height="4" rx="0.5" fill="#B78A4A" />
    <rect x="19.5" y="16" width="3" height="4" rx="0.5" fill="#FFFFFF" fillOpacity="0.85" />
    <rect x="14.5" y="21.5" width="8" height="4.5" rx="0.5" fill="#FFFFFF" fillOpacity="0.25" />
  </svg>
);

export const PageHeader: React.FC<{
  title: string;
  description: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
}> = ({ title, description, meta, actions }) => (
  <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#E2E5DF] dark:border-[#233748]">
    <div className="min-w-0 space-y-1">
      {meta && (
        <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6] flex flex-wrap items-center gap-2">
          {meta}
        </div>
      )}
      <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-[#172A3A] dark:text-[#EFF2EF]">
        {title}
      </h2>
      <p className="text-sm text-[#435666] dark:text-[#B7C4CE] max-w-3xl leading-relaxed">
        {description}
      </p>
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2.5 shrink-0">{actions}</div>}
  </div>
);

export const SectionSurface: React.FC<{
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  noPadding?: boolean;
}> = ({ title, subtitle, action, children, className = '', noPadding = false }) => (
  <section
    className={`bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl ${
      noPadding ? 'overflow-hidden' : 'p-5 sm:p-6'
    } ${className}`}
  >
    {(title || action) && (
      <div
        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          noPadding
            ? 'px-5 py-4 border-b border-[#E2E5DF] dark:border-[#233748]'
            : 'pb-4 mb-4 border-b border-[#E2E5DF] dark:border-[#233748]'
        }`}
      >
        <div className="min-w-0">
          {title && (
            <h3 className="text-base font-semibold text-[#172A3A] dark:text-[#EFF2EF] truncate">
              {title}
            </h3>
          )}
          {subtitle && (
            <p className="text-xs text-[#687783] dark:text-[#8698A6] mt-0.5">{subtitle}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    )}
    {children}
  </section>
);

export const ModalShell: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, maxWidthClass = 'max-w-xl', children }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0C151D]/60 backdrop-blur-[1px] flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${maxWidthClass} bg-white dark:bg-[#12202B] border border-[#CBD1C9] dark:border-[#324C61] rounded-xl shadow-lg max-h-[90vh] flex flex-col overflow-hidden`}
      >
        <div className="px-6 py-4 border-b border-[#E2E5DF] dark:border-[#233748] flex items-start justify-between gap-4 shrink-0">
          <div>
            <h3 className="text-base font-semibold text-[#172A3A] dark:text-[#EFF2EF]">{title}</h3>
            {subtitle && (
              <p className="text-xs text-[#687783] dark:text-[#8698A6] mt-0.5">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela"
            className="p-1.5 -mr-1 text-[#687783] hover:text-[#172A3A] dark:hover:text-white rounded-lg hover:bg-[#F3F4F1] dark:hover:bg-[#172937] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="px-6 py-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
};
