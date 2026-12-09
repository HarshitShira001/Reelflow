# Graph Report - ai-video-generator  (2026-12-09)

## Corpus Check
- 130 files · ~270,378 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 622 nodes · 1189 edges · 25 communities detected
- Extraction: 68% EXTRACTED · 32% INFERRED · 0% AMBIGUOUS · INFERRED: 381 edges (avg confidence: 0.8)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- [[_COMMUNITY_Community 0|Community 0]]
- [[_COMMUNITY_Community 1|Community 1]]
- [[_COMMUNITY_Community 2|Community 2]]
- [[_COMMUNITY_Community 3|Community 3]]
- [[_COMMUNITY_Community 4|Community 4]]
- [[_COMMUNITY_Community 5|Community 5]]
- [[_COMMUNITY_Community 6|Community 6]]
- [[_COMMUNITY_Community 7|Community 7]]
- [[_COMMUNITY_Community 8|Community 8]]
- [[_COMMUNITY_Community 9|Community 9]]
- [[_COMMUNITY_Community 10|Community 10]]
- [[_COMMUNITY_Community 11|Community 11]]
- [[_COMMUNITY_Community 12|Community 12]]
- [[_COMMUNITY_Community 13|Community 13]]
- [[_COMMUNITY_Community 14|Community 14]]
- [[_COMMUNITY_Community 15|Community 15]]
- [[_COMMUNITY_Community 16|Community 16]]
- [[_COMMUNITY_Community 17|Community 17]]
- [[_COMMUNITY_Community 18|Community 18]]
- [[_COMMUNITY_Community 20|Community 20]]
- [[_COMMUNITY_Community 21|Community 21]]
- [[_COMMUNITY_Community 22|Community 22]]
- [[_COMMUNITY_Community 23|Community 23]]
- [[_COMMUNITY_Community 26|Community 26]]
- [[_COMMUNITY_Community 27|Community 27]]

## God Nodes (most connected - your core abstractions)
1. `getDb()` - 77 edges
2. `authenticateRequest()` - 37 edges
3. `domainErrorResponse()` - 37 edges
4. `ArtifactStore` - 24 edges
5. `generateId()` - 21 edges
6. `checkIdempotency()` - 20 edges
7. `saveCommandReceipt()` - 19 edges
8. `requireAuth()` - 19 edges
9. `showToast()` - 15 edges
10. `writeJsonAtomic()` - 14 edges

## Surprising Connections (you probably didn't know these)
- `markAssetDeleting()` --calls--> `getDb()`  [INFERRED]
  web\src\lib\assets.ts → web\src\lib\mongodb.ts
- `revokeAssetGrants()` --calls--> `getDb()`  [INFERRED]
  web\src\lib\assets.ts → web\src\lib\mongodb.ts
- `revokeProjectGrants()` --calls--> `getDb()`  [INFERRED]
  web\src\lib\assets.ts → web\src\lib\mongodb.ts
- `stageSpeech()` --calls--> `hashFile()`  [INFERRED]
  src\pipeline\orchestrator.js → src\utils\utils.js
- `stageValidate()` --calls--> `validateVideo()`  [INFERRED]
  src\pipeline\orchestrator.js → src\validation\validator.js

## Communities

### Community 0 - "Community 0"
Cohesion: 0.06
Nodes (69): loadActiveJobOrCancel(), generateId(), applyVideoCaptionOverrides(), deriveCaptions(), fingerprintNarration(), getVideoCaptions(), validateOverride(), cancelJob() (+61 more)

### Community 1 - "Community 1"
Cohesion: 0.06
Nodes (45): POST(), POST(), POST(), GET(), POST(), GET(), PATCH(), POST() (+37 more)

### Community 2 - "Community 2"
Cohesion: 0.06
Nodes (22): approvePlan(), generatePlanOnly(), generateVideo(), stageCompile(), stagePlan(), stageRender(), stageSpeech(), stageValidate() (+14 more)

### Community 3 - "Community 3"
Cohesion: 0.06
Nodes (30): applyPronunciation(), computeSpeechFingerprint(), elevenLabsRequest(), ElevenLabsSpeech, getApiKey(), buildPlanPrompt(), buildSystemPrompt(), GeminiPlanner (+22 more)

### Community 4 - "Community 4"
Cohesion: 0.05
Nodes (20): ConflictRecoveryPage(), CreatePage(), DashboardPage(), ErrorRecoveryPage(), ExportPage(), GeneratingPage(), ProjectIndexPage(), IdeaPage() (+12 more)

### Community 5 - "Community 5"
Cohesion: 0.09
Nodes (18): handleApplyCandidate(), handleRestoreVersion(), handleSendChat(), showToast(), cycleSpeed(), fmtFrame(), handleConfirmApproval(), handleDownloadMp4() (+10 more)

### Community 6 - "Community 6"
Cohesion: 0.1
Nodes (20): buildBox(), createPlayableMp4Buffer(), createSyntheticMp4Buffer(), ensureRenderAttemptIndexes(), LocalRenderAdapter, writeUint32BE(), VercelSandboxRenderAdapter, assetDocToView() (+12 more)

### Community 7 - "Community 7"
Cohesion: 0.14
Nodes (17): BinarySearchScene(), ChartScene(), ComparisonScene(), ConceptScene(), DiagramScene(), fadeIn(), FlowScene(), normalizeStepsList() (+9 more)

### Community 8 - "Community 8"
Cohesion: 0.14
Nodes (20): setSessionCookie(), checkRateLimit(), clearFailedAttempts(), ensureAuthIndexes(), hashPassword(), normalizeEmail(), recordFailedAttempt(), signInUser() (+12 more)

### Community 9 - "Community 9"
Cohesion: 0.24
Nodes (18): cancelPublishIntent(), computeContentKey(), computePayloadHash(), createPublishIntent(), ensurePublishIndexes(), executePostNow(), getOffsetsForLocalTime(), getProjectPublishIntents() (+10 more)

### Community 10 - "Community 10"
Cohesion: 0.18
Nodes (15): GET(), GET(), decryptSecret(), encryptSecret(), getKey(), connectionDocToView(), createInstagramConnectUrl(), disconnectInstagramConnection() (+7 more)

### Community 11 - "Community 11"
Cohesion: 0.29
Nodes (16): assertR2Config(), buildSpeechAssetKey(), buildTimelineAssetKey(), buildVideoAssetKey(), createPresignedGetUrl(), createPresignedPutUrl(), deleteDevMock(), deleteObject() (+8 more)

### Community 12 - "Community 12"
Cohesion: 0.18
Nodes (3): formatDuration(), getCardPresentation(), getTopicTheme()

### Community 13 - "Community 13"
Cohesion: 0.26
Nodes (10): executeSave(), handleAudienceChange(), handleManualSave(), handleNotesChange(), handleProceedToStoryboard(), handleResolveConflict(), handleTopicChange(), handleUseSuggestion() (+2 more)

### Community 14 - "Community 14"
Cohesion: 0.31
Nodes (8): verifyMediaGrant(), cleanExpiredNonces(), handleAuthorization(), POST(), verifyServiceSignature(), GET(), handleMediaRequest(), HEAD()

### Community 15 - "Community 15"
Cohesion: 0.39
Nodes (1): PexelsVideoProvider

### Community 16 - "Community 16"
Cohesion: 0.33
Nodes (5): handleSelectTimezone(), handleSelectVoice(), reloadPreferences(), savePreference(), showToast()

### Community 17 - "Community 17"
Cohesion: 0.38
Nodes (3): isPlaceholderFlowSteps(), resolveComponent(), SceneWithAudio()

### Community 18 - "Community 18"
Cohesion: 0.83
Nodes (3): callGeminiBrainstorm(), generateFallbackSuggestions(), POST()

### Community 20 - "Community 20"
Cohesion: 0.67
Nodes (2): handleRetry(), showToast()

### Community 21 - "Community 21"
Cohesion: 0.67
Nodes (2): PublishExportScreen(), useToast()

### Community 22 - "Community 22"
Cohesion: 0.83
Nodes (3): handleCancelPublication(), handleRetryPublication(), showToast()

### Community 23 - "Community 23"
Cohesion: 0.67
Nodes (2): getTomorrowDefault(), ScheduleReviewScreen()

### Community 26 - "Community 26"
Cohesion: 1.0
Nodes (2): handleResolveConflict(), showToast()

### Community 27 - "Community 27"
Cohesion: 1.0
Nodes (2): handleStateChange(), handleSubmit()

## Knowledge Gaps
- **Thin community `Community 15`** (9 nodes): `PexelsVideoProvider`, `.constructor()`, `.downloadVideo()`, `.fetchImageForScene()`, `.fetchVideoForScene()`, `.searchPexelsVideo()`, `.searchPixabayImage()`, `.searchPixabayVideo()`, `pexels-video.js`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Community 20`** (4 nodes): `copyDiagnosticLogs()`, `handleRetry()`, `showToast()`, `GenerationErrorScreen.tsx`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Community 21`** (4 nodes): `getUtcOffsetForLocal()`, `PublishExportScreen()`, `useToast()`, `PublishExportScreen.tsx`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Community 23`** (4 nodes): `formatSeconds()`, `getTomorrowDefault()`, `ScheduleReviewScreen()`, `ScheduleReviewScreen.tsx`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Community 26`** (3 nodes): `handleResolveConflict()`, `showToast()`, `PlanningRecoveryScreen.tsx`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.
- **Thin community `Community 27`** (3 nodes): `handleStateChange()`, `handleSubmit()`, `SignInScreen.tsx`
  Too small to be a meaningful cluster - may be noise or needs more connections extracted.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `getDb()` connect `Community 0` to `Community 1`, `Community 4`, `Community 6`, `Community 8`, `Community 9`, `Community 10`, `Community 14`, `Community 18`?**
  _High betweenness centrality (0.148) - this node is a cross-community bridge._
- **Why does `validateSession()` connect `Community 4` to `Community 8`, `Community 1`, `Community 0`?**
  _High betweenness centrality (0.060) - this node is a cross-community bridge._
- **Are the 75 inferred relationships involving `getDb()` (e.g. with `GET()` and `POST()`) actually correct?**
  _`getDb()` has 75 INFERRED edges - model-reasoned connections that need verification._
- **Are the 35 inferred relationships involving `authenticateRequest()` (e.g. with `POST()` and `GET()`) actually correct?**
  _`authenticateRequest()` has 35 INFERRED edges - model-reasoned connections that need verification._
- **Are the 35 inferred relationships involving `domainErrorResponse()` (e.g. with `POST()` and `POST()`) actually correct?**
  _`domainErrorResponse()` has 35 INFERRED edges - model-reasoned connections that need verification._
- **Are the 18 inferred relationships involving `generateId()` (e.g. with `POST()` and `createStagingAsset()`) actually correct?**
  _`generateId()` has 18 INFERRED edges - model-reasoned connections that need verification._
- **Should `Community 0` be split into smaller, more focused modules?**
  _Cohesion score 0.06 - nodes in this community are weakly interconnected._