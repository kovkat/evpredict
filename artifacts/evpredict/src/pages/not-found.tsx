import { Link } from 'wouter';

/** Dead end: drawn after the Ukrainian road sign 5.30 */
export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] w-full flex-col items-center justify-center p-6 text-center">
      <svg width="88" height="88" viewBox="0 0 88 88" aria-hidden="true" className="mb-6 drop-shadow-[0_10px_24px_rgb(31_95_209/.35)]">
        <rect width="88" height="88" rx="14" fill="#1f5fd1" />
        <rect x="5" y="5" width="78" height="78" rx="10" fill="none" stroke="#fff" strokeWidth="2.5" />
        <rect x="37" y="34" width="14" height="40" fill="#fff" />
        <rect x="22" y="20" width="44" height="14" fill="#d1352b" />
      </svg>
      <h1 className="text-[26px] font-bold">Тут дорога закінчується</h1>
      <p className="mt-2 max-w-sm text-[14.5px] text-dim">Такої сторінки в застосунку немає. Можливо, адресу введено з помилкою.</p>
      <Link href="/dashboard" className="action-primary mt-6">Повернутися на огляд</Link>
    </div>
  );
}
