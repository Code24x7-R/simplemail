/**
 * Folder classification for PST import. Outlook stores mail in IPF.Note and
 * IPF.Imap folders, but older/shared stores also use folders with no container
 * class. Calendar/contact/task/configuration containers are not mail.
 */
const NON_MAIL_CONTAINER =
  /^(Outlook\.|IPF$|IPF\.(Appointment|Contact|Task|StickyNote|Journal|Configuration|Files|SkypeTeams)|IPF\.Note\.OutlookHomepage)/i

export function isMailFolderContainerClass(containerClass: string): boolean {
  const value = containerClass.trim()
  if (!value) return true
  return !NON_MAIL_CONTAINER.test(value)
}

/**
 * These folders are offered but unticked by default. Users can still include
 * them explicitly; the importer itself does not silently discard them.
 */
export function isDefaultExcludedPstFolder(name: string): boolean {
  return /^(deleted(?:\s+items|\s+messages)?|trash|sync issues.*|conflicts|local failures.*|server failures.*)$/i.test(
    name.trim()
  )
}
