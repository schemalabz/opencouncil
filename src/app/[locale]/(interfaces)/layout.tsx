import React from "react"
import Header from "@/components/layout/Header"
import Footer from "@/components/layout/Footer"
import { getRealm } from "@/lib/realm.server"
import { hasExplainPage } from "@/lib/explain/availability"
import { SearchCoverageNote } from "@/components/search/SearchCoverageNote"

export default async function Layout({
  children
}: {
  children: React.ReactNode,
  params: Promise<{ locale: string }>
}) {
  const realm = await getRealm();

  return (
    <div className="min-h-screen">
      <Header path={[]} noContainer={true} showExplain={hasExplainPage(realm)} />
      {/* A full screen, so that the footer starts below the fold and the results
          do not push it down when they load (CLS). */}
      <main id="main-content" className="min-h-screen">
        {children}
      </main>
      {/* This group holds only /search, so the note belongs to every page in it.
          Move it into the page if that stops being true. */}
      {hasExplainPage(realm) && <SearchCoverageNote />}
      <Footer realm={realm} />
    </div>
  );
}
