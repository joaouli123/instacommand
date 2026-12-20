/**
 * A company is either an Instagram professional account (with or without a
 * Facebook Page) or a Facebook-only company: a Facebook Page without a linked
 * Instagram. The API marks those with kind "facebook_page" and igUserId null;
 * their igUsername holds the Page name, never an Instagram handle.
 */
export type CompanyLike = {
  kind?: string | null
  igUserId?: string | null
  igUsername?: string | null
  pageName?: string | null
}

export const isFacebookOnlyCompany = (company: CompanyLike | null | undefined): boolean =>
  Boolean(company) && (company!.kind === "facebook_page" || company!.igUserId === null)

/** Display name: "@handle" for an Instagram company, the Page name for a Facebook-only one. */
export const companyLabel = (company: CompanyLike | null | undefined, fallback = ""): string => {
  if (!company) return fallback
  if (isFacebookOnlyCompany(company)) return company.pageName || company.igUsername || fallback
  return company.igUsername ? `@${company.igUsername}` : fallback
}

/** First letter for avatar fallbacks. */
export const companyInitial = (company: CompanyLike | null | undefined): string =>
  (companyLabel(company).replace(/^@/, "")[0] || "?").toUpperCase()
