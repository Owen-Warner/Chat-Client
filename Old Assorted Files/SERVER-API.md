# Chat Client Server API

## Overview

This document defines the server-side API for the chat client. The server is implemented in TypeScript. All data exchange uses JSON. The architecture follows MVC (Model-View-Controller) design.

All endpoints except `POST /login` require authentication via an `Authorization: Bearer <token>` header. The token is returned from `POST /login` and is invalidated by `POST /logout`.

---

## Architecture: MVC

### View

Since this is a REST API, Views are the JSON response shapes returned by each endpoint. All responses follow a consistent envelope:

#### Success Response
```ts
interface SuccessResponse<T> {
  success: true;
  data: T;
}
```

#### Error Response
```ts
interface ErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
  };
}
```

---

### Controller

Controllers map HTTP routes to business logic. Each controller handles a related group of endpoints.

| Controller            | Responsibility                                              |
|-----------------------|-------------------------------------------------------------|
| `AuthController`      | User login and logout                                       |
| `UserController`      | Listing, getting, and updating users                        |
| `ThreadController`    | Creating, editing, deleting, and listing threads            |
| `MessageController`   | Fetching, posting, editing, and deleting messages           |
| `PermissionController`| Reading, setting permissions, and managing thread admins    |
| `SummaryController`   | Generating AI summaries for threads via Claude              |
| `SessionController`   | Managing which thread the user is currently viewing         |

---

## Endpoint Summary

All endpoints except `POST /login` require `Authorization: Bearer <token>`.

| Method   | Path                                                       | Request Body                                          | Response Data      |
|----------|------------------------------------------------------------|-------------------------------------------------------|--------------------|
| `POST`   | `/login`                                                   | `{ username: string, password: string }`              | `Session`          |
| `POST`   | `/logout`                                                  | —                                                     | `null`             |
| `GET`    | `/users`                                                   | —                                                     | `User[]`           |
| `GET`    | `/users/:userId`                                           | —                                                     | `User`             |
| `PUT`    | `/users/:userId`                                           | `{ role: 'admin' \| 'user' }`                         | `User`             |
| `GET`    | `/threads`                                                 | —                                                     | `Thread[]` *(filtered by canRead)* |
| `POST`   | `/threads`                                                 | `{ title: string }`                                   | `Thread`           |
| `GET`    | `/threads/:threadId`                                       | —                                                     | `Thread`           |
| `PUT`    | `/threads/:threadId`                                       | `{ title?: string }`                                  | `Thread`           |
| `POST`   | `/threads/:threadId/delete`                                | —                                                     | `null`             |
| `GET`    | `/threads/:threadId/messages`                              | —                                                     | `Message[]`        |
| `POST`   | `/threads/:threadId/messages`                              | `{ content: string }`                                 | `Message`          |
| `PUT`    | `/threads/:threadId/messages/:messageId`                   | `{ content: string }`                                 | `Message`          |
| `POST`   | `/threads/:threadId/messages/:messageId/delete`            | —                                                     | `null`             |
| `GET`    | `/threads/:threadId/permissions`                           | —                                                     | `ThreadPermissions` |
| `PUT`    | `/threads/:threadId/permissions`                           | `{ defaultCanRead?: boolean, defaultCanPost?: boolean }` | `ThreadPermissions` |
| `POST`   | `/threads/:threadId/admins/:userId`                        | —                                                     | `Thread`           |
| `POST`   | `/threads/:threadId/admins/:userId/remove`                 | —                                                     | `Thread`           |
| `PUT`    | `/threads/:threadId/permissions/users/:userId`             | `{ canRead?: boolean \| null, canPost?: boolean \| null }` | `ThreadPermissions` |
| `POST`   | `/threads/:threadId/permissions/users/:userId/remove`      | —                                                     | `ThreadPermissions` |
| `POST`   | `/threads/:threadId/summary`                               | —                                                     | `Thread`           |
| `GET`    | `/session`                                                 | —                                                     | `Session`          |
| `PUT`    | `/session/active-thread`                                   | `{ threadId: string \| null }`                        | `Session`          |

All responses are wrapped in `SuccessResponse<T>` on success or `ErrorResponse` on failure.

---

## API Endpoints

### Auth

#### `POST /login`
Register or log in. If the username does not exist, a new account is created with the provided password. If the username exists, the password is verified. The first user to register is automatically assigned the `admin` role; all subsequent users receive the `user` role.

Returns a session token to be included as `Authorization: Bearer <token>` in all subsequent requests.

- **Controller:** `AuthController.login`
- **Auth required:** No
- **Request Body:**
  ```ts
  {
    username: string;
    password: string;
  }
  ```
- **Response:** `SuccessResponse<Session>`
- **Errors:** `INVALID_BODY`, `INVALID_CREDENTIALS`

---

#### `POST /logout`
Invalidate the current session token.

- **Controller:** `AuthController.logout`
- **Response:** `SuccessResponse<null>`
- **Errors:** `UNAUTHORIZED`

---

### Users

#### `GET /users`
List all registered users.

- **Controller:** `UserController.list`
- **Response:** `SuccessResponse<User[]>`
- **Errors:** `UNAUTHORIZED`

---

#### `GET /users/:userId`
Get a specific user by ID.

- **Controller:** `UserController.get`
- **Response:** `SuccessResponse<User>`
- **Errors:** `UNAUTHORIZED`, `USER_NOT_FOUND`

---

#### `PUT /users/:userId`
Change a user's role. Only global admins may call this endpoint.

- **Controller:** `UserController.update`
- **Request Body:**
  ```ts
  {
    role: 'admin' | 'user';
  }
  ```
- **Response:** `SuccessResponse<User>`
- **Errors:** `UNAUTHORIZED`, `PERMISSION_DENIED`, `USER_NOT_FOUND`

---

### Threads

#### `GET /threads`
List all threads the authenticated user has effective `canRead` permission for.

- **Controller:** `ThreadController.list`
- **Response:** `SuccessResponse<Thread[]>`
- **Errors:** `UNAUTHORIZED`

---

#### `POST /threads`
Start a new thread. The authenticated user is recorded as the creator and is automatically added as a thread admin.

- **Controller:** `ThreadController.create`
- **Request Body:**
  ```ts
  {
    title: string;
  }
  ```
- **Response:** `SuccessResponse<Thread>`
- **Errors:** `UNAUTHORIZED`, `INVALID_BODY`

---

#### `GET /threads/:threadId`
Get details of a specific thread, including its title, summary, and permissions. Requires the authenticated user to have effective `canRead` permission.

- **Controller:** `ThreadController.get`
- **Response:** `SuccessResponse<Thread>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `PUT /threads/:threadId`
Edit a thread's title. Requires the authenticated user to be a thread admin or global admin.

- **Controller:** `ThreadController.update`
- **Request Body:** *(title optional)*
  ```ts
  {
    title?: string;
  }
  ```
- **Response:** `SuccessResponse<Thread>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `POST /threads/:threadId/delete`
Delete a thread and all its messages. Requires the authenticated user to be a thread admin or global admin.

- **Controller:** `ThreadController.delete`
- **Response:** `SuccessResponse<null>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

### Messages

Messages within a thread are always returned in chronological order, oldest to newest.

#### `GET /threads/:threadId/messages`
Get all messages in a thread. Requires the authenticated user to have effective `canRead` permission.

- **Controller:** `MessageController.list`
- **Query Parameters:**
  - `before`: ISO 8601 timestamp — return only messages before this time
  - `limit`: integer — max number of messages to return (default: 50)
- **Response:** `SuccessResponse<Message[]>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `POST /threads/:threadId/messages`
Post a new message to a thread. Requires the authenticated user to have effective `canPost` permission. Marks `summaryUpToDate` as `false` on the thread.

- **Controller:** `MessageController.create`
- **Request Body:**
  ```ts
  {
    content: string;
  }
  ```
- **Response:** `SuccessResponse<Message>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `PUT /threads/:threadId/messages/:messageId`
Edit a message's content. Requires the authenticated user to be the original author or a global admin.

- **Controller:** `MessageController.update`
- **Request Body:**
  ```ts
  {
    content: string;
  }
  ```
- **Response:** `SuccessResponse<Message>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `MESSAGE_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `POST /threads/:threadId/messages/:messageId/delete`
Delete a message. Requires the authenticated user to be the original author, a thread admin, or a global admin.

- **Controller:** `MessageController.delete`
- **Response:** `SuccessResponse<null>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `MESSAGE_NOT_FOUND`, `PERMISSION_DENIED`

---

### Permissions

Thread permissions consist of default flags that apply to all users, plus per-user overrides that can grant or deny access to specific users. Thread admins and global admins may modify all permission settings.

#### Effective Permission Rules
- A user's effective `canRead` = their override value if set, otherwise `defaultCanRead`.
- A user's effective `canPost` = their override value if set, otherwise `defaultCanPost`.
- If a user's effective `canRead` is `false`, their effective `canPost` is also `false` regardless of any override.
- Thread admins and global admins always have full read and post access, regardless of permission settings.

---

#### `GET /threads/:threadId/permissions`
Get the current permission settings for a thread, including all per-user overrides. Requires the authenticated user to have effective `canRead` permission.

- **Controller:** `PermissionController.get`
- **Response:** `SuccessResponse<ThreadPermissions>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `PUT /threads/:threadId/permissions`
Update the default read/post flags for a thread. Requires thread admin or global admin.

- **Controller:** `PermissionController.update`
- **Request Body:** *(only provided fields are updated)*
  ```ts
  {
    defaultCanRead?: boolean;
    defaultCanPost?: boolean;
  }
  ```
- **Response:** `SuccessResponse<ThreadPermissions>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `POST /threads/:threadId/admins/:userId`
Add a user as a thread admin. Requires thread admin or global admin. A user must exist to be added.

- **Controller:** `PermissionController.addAdmin`
- **Response:** `SuccessResponse<Thread>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `USER_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `POST /threads/:threadId/admins/:userId/remove`
Remove a user from the thread admin list. Requires thread admin or global admin. The thread creator cannot be removed.

- **Controller:** `PermissionController.removeAdmin`
- **Response:** `SuccessResponse<Thread>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `USER_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `PUT /threads/:threadId/permissions/users/:userId`
Set a per-user permission override for a specific user. Passing `null` for a field removes that override and falls back to the thread default. Requires thread admin or global admin.

- **Controller:** `PermissionController.setUserOverride`
- **Request Body:** *(at least one field required)*
  ```ts
  {
    canRead?: boolean | null;   // null removes the override for canRead
    canPost?: boolean | null;   // null removes the override for canPost
  }
  ```
- **Response:** `SuccessResponse<ThreadPermissions>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `USER_NOT_FOUND`, `PERMISSION_DENIED`

---

#### `POST /threads/:threadId/permissions/users/:userId/remove`
Remove all per-user permission overrides for a specific user, reverting them to the thread defaults. Requires thread admin or global admin.

- **Controller:** `PermissionController.removeUserOverride`
- **Response:** `SuccessResponse<ThreadPermissions>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `USER_NOT_FOUND`, `PERMISSION_DENIED`

---

### Summary

#### `POST /threads/:threadId/summary`
Generate an AI summary of all messages in a thread using Claude. Requires the authenticated user to have effective `canRead` permission. If no new messages have been posted since the last generation, the cached summary is returned without calling Claude again. Calling this on a thread with no messages will produce a summary indicating there are no messages yet.

- **Controller:** `SummaryController.generate`
- **Response:** `SuccessResponse<Thread>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`, `SUMMARY_GENERATION_FAILED`

---

### Session (Active Thread)

The active thread is stored per-session and is not persisted — it resets when the user logs out or the session expires.

#### `GET /session`
Get the current session state, including the authenticated user's info and active thread.

- **Controller:** `SessionController.get`
- **Response:** `SuccessResponse<Session>`
- **Errors:** `UNAUTHORIZED`

---

#### `PUT /session/active-thread`
Switch which existing thread the current user is viewing. Requires the authenticated user to have effective `canRead` permission on the target thread. Pass `null` to deselect without a permission check.

- **Controller:** `SessionController.setActiveThread`
- **Request Body:**
  ```ts
  { threadId: string | null }   // null to deselect
  ```
- **Response:** `SuccessResponse<Session>`
- **Errors:** `UNAUTHORIZED`, `THREAD_NOT_FOUND`, `PERMISSION_DENIED`

---

## Model

Data structures that represent the core domain objects stored and manipulated by the server.

#### `User`
```ts
interface User {
  id: string;
  username: string;
  role: 'admin' | 'user';
}
```

#### `Session`
```ts
interface Session {
  token: string;               // Bearer token for use in Authorization header
  userId: string;
  username: string;
  role: 'admin' | 'user';
  activeThreadId: string | null;  // Resets on logout
}
```

#### `Thread`
```ts
interface Thread {
  id: string;
  title: string;
  createdAt: string;           // ISO 8601 timestamp
  createdBy: string;           // userId of the creator
  admins: string[];            // userIds of thread admins; always includes createdBy
  summary: string | null;      // AI-generated via POST /threads/:threadId/summary; null if never generated
  summaryUpToDate: boolean;    // true on creation; false when a message is posted; true again after generation
  permissions: ThreadPermissions;
}
```

#### `ThreadPermissions`
```ts
interface ThreadPermissions {
  defaultCanRead: boolean;
  defaultCanPost: boolean;
  userOverrides: UserPermissionOverride[];
}
```

#### `UserPermissionOverride`
```ts
interface UserPermissionOverride {
  userId: string;
  username: string;
  canRead: boolean | null;    // null means "use defaultCanRead"
  canPost: boolean | null;    // null means "use defaultCanPost"
}
```

#### `Message`
```ts
interface Message {
  id: string;
  threadId: string;
  content: string;
  authorId: string;            // userId of the author
  authorUsername: string;      // username at time of posting
  createdAt: string;           // ISO 8601 timestamp
  editedAt: string | null;
}
```

---

## Error Codes

| Code                       | HTTP Status | Description                                                    |
|----------------------------|-------------|----------------------------------------------------------------|
| `INVALID_BODY`             | 400         | The request body is missing or malformed                       |
| `INVALID_CREDENTIALS`      | 401         | The provided password is incorrect                             |
| `UNAUTHORIZED`             | 401         | No valid session token was provided                            |
| `PERMISSION_DENIED`        | 403         | The authenticated user does not have permission for this action|
| `THREAD_NOT_FOUND`         | 404         | The requested thread does not exist                            |
| `MESSAGE_NOT_FOUND`        | 404         | The requested message does not exist                           |
| `USER_NOT_FOUND`           | 404         | The requested user does not exist                              |
| `SUMMARY_GENERATION_FAILED`| 502         | The Claude API call failed to generate a summary               |
