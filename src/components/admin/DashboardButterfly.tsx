import Image from "next/image";

/**
 * The mark, large and faint, rising from behind the first strip of figures: the
 * one drawing in the back office. The file carries wide blank margins, so the
 * box crops to its ink. The parent isolates, and the strip is opaque, so the
 * lower wings stay hidden.
 */
export function DashboardButterfly() {
    return (
        <div aria-hidden className="pointer-events-none absolute -top-4 right-6 -z-10 mt-0! hidden aspect-[777/646] w-52 select-none overflow-hidden opacity-[0.06] md:block">
            <Image src="/logo.png" alt="" width={1606} height={1354} className="absolute left-[-53.3%] top-[-54.8%] w-[206.7%] max-w-none grayscale" />
        </div>
    );
}
