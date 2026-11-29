/**
 * The project's one database, with sign-in: `withAuth` adds the platform's Session (one per device) and
 * Identity (how an account signs in) beside these models. Every server file imports `db` from here.
 *
 * Ownership. A Space belongs to an account (`user`) or, for a guest, to the device (`session`, `user` null);
 * a sign-in moves the device's guest spaces to the account (access.server.ts). Deleting a User deletes every
 * row that points at it, deleting a Space deletes its variants, deleting a Publication its likes, favorites,
 * comments and reports. A Publication is a sanitized copy and does not point at its space.
 *
 * Name: a `*.server.ts` file, because `model`, `t` and `defineDb` are globals of server files only (a plain
 * `db.ts` fails the compile).
 */
import type { SceneDocument } from "../scene/types"
import type { PlanPreview } from "./types"

export const ROOM_TYPES = ["living", "bedroom", "kitchen", "office", "kids", "other"] as const

const User = model({
  nickname: t.string().default(""),
  bio: t.string().default(""),
  avatar: t.image({ max: 192 }).optional(),
  /** `user_id` in every DTO and `uid` in API tokens. Derived once (access.server.ts): the numeric row id is
   *  given again after a deletion, so it never leaves the server. */
  publicId: t.string().optional().unique(),
  createdAt: t.date().default("now"),
})

const Space = model({
  id: t.uuid(),
  user: t.one("User").optional().onDelete("cascade"),
  session: t.one("Session").optional().onDelete("cascade"),
  /** `<owner>|<request_id>`: createSpace is idempotent per owner. */
  requestKey: t.string().unique(),
  /** sha256 of the request (title, scan id, scene): the same request_id with other data is a conflict. */
  fingerprint: t.string(),
  title: t.string(),
  titleKey: t.string().index(),
  /** The immutable source scene, private to the owner. */
  source: t.json<SceneDocument>(),
  scanId: t.string().optional(),
  areaM2: t.float().optional(),
  aspect: t.float().optional(),
  rooms: t.int(),
  objects: t.int(),
  preview: t.json<PlanPreview>(),
  createdAt: t.date().default("now"),
  updatedAt: t.date().default("now"),
  variants: t.many("Variant"),
})

const Variant = model({
  id: t.uuid(),
  space: t.one("Space").onDelete("cascade"),
  title: t.string(),
  /** Optimistic concurrency: every saved change adds one. */
  revision: t.int().default(1),
  captureId: t.string().optional(),
  scene: t.json<SceneDocument>(),
  createdAt: t.date().default("now"),
  updatedAt: t.date().default("now"),
})

const RoomCapture = model({
  id: t.uuid(),
  space: t.one("Space").onDelete("cascade"),
  requestKey: t.string().unique(),
  roomKey: t.string(),
  title: t.string(),
  scene: t.json<SceneDocument>(),
  preview: t.json<PlanPreview>(),
  createdAt: t.date().default("now"),
})

const Publication = model({
  id: t.uuid(),
  author: t.one("User").onDelete("cascade"),
  title: t.string(),
  titleKey: t.string().index(),
  description: t.string(),
  roomType: t.enum(...ROOM_TYPES),
  areaM2: t.float().optional(),
  aspect: t.float().optional(),
  rooms: t.int(),
  /** Sanitized (scene.ts sanitizeScene): no scan id, observation ids, confidences or uncertainty. */
  scene: t.json<SceneDocument>(),
  preview: t.json<PlanPreview>(),
  likes: t.int().default(0),
  favorites: t.int().default(0),
  comments: t.int().default(0),
  /** Reports from distinct accounts; from HIDE_AFTER_REPORTS on only the author sees it. */
  reports: t.int().default(0),
  createdAt: t.date().default("now").index(),
  likeRows: t.many("Like"),
  favoriteRows: t.many("Favorite"),
  commentRows: t.many("Comment"),
})

const Like = model({
  publication: t.one("Publication").onDelete("cascade").unique("like"),
  user: t.one("User").onDelete("cascade").unique("like"),
  createdAt: t.date().default("now"),
})

const Favorite = model({
  publication: t.one("Publication").onDelete("cascade").unique("favorite"),
  user: t.one("User").onDelete("cascade").unique("favorite"),
  createdAt: t.date().default("now"),
})

const Comment = model({
  id: t.uuid(),
  publication: t.one("Publication").onDelete("cascade"),
  author: t.one("User").onDelete("cascade"),
  text: t.string(),
  replyToId: t.string().optional(),
  createdAt: t.date().default("now"),
})

const Report = model({
  publication: t.one("Publication").onDelete("cascade").unique("report"),
  reporter: t.one("User").onDelete("cascade").unique("report"),
  reason: t.string(),
  createdAt: t.date().default("now"),
})

/** Write counters per device and action group (access.server.ts throttle). */
const Throttle = model({
  key: t.string().unique(),
  session: t.one("Session").onDelete("cascade"),
  windowStart: t.date(),
  count: t.int(),
})

export const db = defineDb({ User, Space, Variant, RoomCapture, Publication, Like, Favorite, Comment, Report, Throttle }).withAuth({ model: "User" })

/** A publication with this many reports is hidden from everyone but its author. */
export const HIDE_AFTER_REPORTS = 3
