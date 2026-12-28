import { SkeletonRows } from "@/components/ui";

export default function AdminLoading() {
  return (
    <div className="flex h-full bg-white" aria-busy="true" aria-label="正在加载">
      <aside className="hidden w-[252px] shrink-0 flex-col border-r border-line bg-[#f6f8fc] p-4 lg:flex">
        <div className="space-y-2 pt-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-9 w-full rounded-[10px]" />
          ))}
        </div>
        <div className="mt-8 space-y-2 border-t border-line pt-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-2.5 py-1">
              <span className="skeleton size-7 shrink-0 rounded-lg" />
              <span className="skeleton h-3.5 flex-1" />
            </div>
          ))}
        </div>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[74px] items-center gap-4 border-b border-line px-5 md:px-7">
          <span className="skeleton h-7 w-28" />
          <span className="skeleton ml-auto hidden h-10 w-64 rounded-[9px] sm:block" />
          <span className="skeleton h-10 w-24 rounded-[9px]" />
        </div>
        <SkeletonRows rows={8} avatar className="flex-1 overflow-hidden [&>div]:px-5 md:[&>div]:px-7" />
      </section>
    </div>
  );
}
