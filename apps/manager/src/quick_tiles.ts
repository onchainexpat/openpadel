// The phone's + sheet's tiles (QuickSheet.tsx, the ManagerQuick board): each only for someone whose roles open the flow
// it goes to, in the board's order. Kept apart from the sheet so it's tested on its own; no Preact here.

/** What a person may do and read, as App.tsx knows it (mayCreate, mayDo, the areas their roles read). */
export type QuickAccess = { create: (action: string) => boolean; may: (action: string) => boolean; show: (area: string) => boolean; messages: boolean };
export type QuickTile = { key: "book" | "walk_in" | "check_in" | "block" | "message" | "refund" | "member" | "session"; href: string };

export function quickTiles(a: QuickAccess): QuickTile[] {
  const courts = a.show("bookings");
  const all: [QuickTile, boolean][] = [
    [{ key: "book", href: "/courts?do=book" }, courts && a.create("booking.create")],
    [{ key: "walk_in", href: "/courts?do=walkin" }, courts && a.create("booking.create")],
    [{ key: "check_in", href: "/today#now-next" }, courts && a.may("booking.check_in")],
    [{ key: "block", href: "/courts?do=block" }, courts && a.create("court.block")],
    [{ key: "message", href: "/messages/new" }, a.messages && a.may("broadcast.send")],
    [{ key: "refund", href: "/bookings" }, courts && a.may("booking.refund")],
    [{ key: "member", href: "/people?add=1" }, a.show("members") && a.may("person.create")],
    [{ key: "session", href: "/programs?new=clinic" }, a.show("programs") && a.create("program.create")],
  ];
  return all.filter(([, yes]) => yes).map(([x]) => x);
}
