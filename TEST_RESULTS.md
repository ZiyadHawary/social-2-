# Social-2 • verification on 31 December 2026

Node 24.18.0 • TypeScript 5.9.3 • MongoDB 8.0.12 • macOS ARM64

Clean installation from the package lock with cached dependencies, TypeScript compilation and npm test passed. 11 tests passed with zero failures and zero skips. Tests used a temporary MongoDB instance. The supplied collection passed Postman v2.1 schema validation with 36 requests. HTTP tests used Node's test runner. No requests were executed through the Postman desktop application.

- signup, confirmation, one-use OTP and hashed passwords
- authentication and protected profile updates
- search, suggestions, private requests, accept and unfollow
- refresh rotation, logout and replay protection
- expired reset OTP, password reset and old session invalidation
- Google account creation with injected identity verifier
- reject invalid upload and missing cloud configuration
- posts require authentication, reject forged authors and enforce ownership
- comment author edits, stranger denied, post owner moderates
- private posts and deleted post comments stay hidden
- password change and account-wide logout end all sessions

Email and Google identity use test adapters in the automated suite. External SMTP, Google OAuth, Redis and any live cloud services were not exercised.
