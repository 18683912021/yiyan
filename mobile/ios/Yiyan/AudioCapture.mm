#import <React/RCTEventEmitter.h>
#import <React/RCTBridgeModule.h>
#import <React/RCTUtils.h>
#import <AVFoundation/AVFoundation.h>
#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <Security/Security.h>
#include <cmath>

// iOS uses foreground microphone input only; no call capture or background audio.
@interface AudioCapture : RCTEventEmitter <RCTBridgeModule, NSURLSessionWebSocketDelegate, UIDocumentPickerDelegate>
@property(nonatomic, strong) AVAudioEngine *engine;
@property(nonatomic, strong) NSURLSession *session;
@property(nonatomic, strong) NSURLSessionWebSocketTask *wire;
@property(nonatomic, strong) NSTimer *heartbeat;
@property(nonatomic, copy) NSString *wireId;
@property(nonatomic) NSUInteger generation;
@property(nonatomic) NSUInteger micGeneration;
@property(nonatomic) NSUInteger pendingBytes;
@property(nonatomic) NSTimeInterval lastSent;
@property(nonatomic) BOOL listening;
@property(nonatomic, copy) RCTPromiseResolveBlock documentResolve;
@property(nonatomic, copy) RCTPromiseRejectBlock documentReject;
@property(nonatomic) BOOL exporting;
@property(nonatomic, strong) NSURL *pendingExport;
@end

@implementation AudioCapture
RCT_EXPORT_MODULE(AudioCapture)
+ (BOOL)requiresMainQueueSetup { return YES; }
- (dispatch_queue_t)methodQueue { return dispatch_get_main_queue(); }
- (NSArray<NSString *> *)supportedEvents { return @[@"MicFrame", @"MicInterrupted", @"OverlayChanged", @"TranslationWire"]; }
- (void)startObserving { self.listening = YES; }
- (void)stopObserving { self.listening = NO; }
- (instancetype)init {
  if ((self = [super init])) {
    // Keychain survives uninstall; a fresh installation must not restore an old login.
    NSUserDefaults *preferences = NSUserDefaults.standardUserDefaults;
    if (![preferences boolForKey:@"yiyan.installed"]) {
      SecItemDelete((__bridge CFDictionaryRef)[self tokenQuery]);
      [preferences setBool:YES forKey:@"yiyan.installed"];
    }
    NSNotificationCenter *n = NSNotificationCenter.defaultCenter;
    [n addObserver:self selector:@selector(background:) name:UIApplicationWillResignActiveNotification object:nil];
    [n addObserver:self selector:@selector(interrupted:) name:AVAudioSessionInterruptionNotification object:nil];
    [n addObserver:self selector:@selector(routeChanged:) name:AVAudioSessionRouteChangeNotification object:nil];
    [n addObserver:self selector:@selector(audioReset:) name:AVAudioSessionMediaServicesWereResetNotification object:nil];
  }
  return self;
}
- (void)emit:(NSString *)name body:(NSDictionary *)body { if (self.listening) [self sendEventWithName:name body:body]; }
- (void)stopInput {
  self.micGeneration++;
  if (!self.engine) return;
  [self.engine.inputNode removeTapOnBus:0]; [self.engine stop]; self.engine = nil;
  [AVAudioSession.sharedInstance setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
  UIApplication.sharedApplication.idleTimerDisabled = NO;
}
- (void)interruptInput:(NSString *)message {
  if (!self.engine) return;
  [self stopInput]; [self emit:@"MicInterrupted" body:@{@"message": message}];
}
- (void)background:(NSNotification *)note { [self interruptInput:@"已离开译言，麦克风已暂停。返回后请手动继续"]; }
- (void)interrupted:(NSNotification *)note { if ([note.userInfo[AVAudioSessionInterruptionTypeKey] integerValue] == AVAudioSessionInterruptionTypeBegan) [self interruptInput:@"麦克风被系统中断，结束通话后请手动继续"]; }
- (void)routeChanged:(NSNotification *)note {
  NSInteger reason = [note.userInfo[AVAudioSessionRouteChangeReasonKey] integerValue];
  if (reason == AVAudioSessionRouteChangeReasonOldDeviceUnavailable || reason == AVAudioSessionRouteChangeReasonNewDeviceAvailable)
    [self interruptInput:@"音频设备已切换，请确认后重新开启麦克风"];
}
- (void)audioReset:(NSNotification *)note { [self interruptInput:@"系统音频服务已重置，请重新开启麦克风"]; }
RCT_REMAP_METHOD(startMic, startMicWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.engine) { reject(@"BUSY", @"麦克风已开启", nil); return; }
  NSUInteger request = ++self.micGeneration;
  [AVAudioSession.sharedInstance requestRecordPermission:^(BOOL granted) {
    dispatch_async(dispatch_get_main_queue(), ^{
      if (request != self.micGeneration) { reject(@"CANCELLED", @"麦克风准备已取消", nil); return; }
      if (!granted) { reject(@"PERMISSION", @"麦克风权限已关闭，请在系统设置中允许", nil); return; }
      if (UIApplication.sharedApplication.applicationState != UIApplicationStateActive) { reject(@"BACKGROUND", @"请返回译言后开启麦克风", nil); return; }
      NSError *error = nil;
      AVAudioSession *audio = AVAudioSession.sharedInstance;
      if (![audio setCategory:AVAudioSessionCategoryRecord mode:AVAudioSessionModeMeasurement options:0 error:&error] || ![audio setActive:YES error:&error]) { reject(@"MIC_FAILED", @"麦克风正被占用，请稍后重试", error); return; }
      AVAudioEngine *engine = [AVAudioEngine new];
      AVAudioFormat *input = [engine.inputNode outputFormatForBus:0];
      if (input.sampleRate <= 0 || input.channelCount == 0) { [audio setActive:NO error:nil]; reject(@"MIC_FAILED", @"当前麦克风不可用", nil); return; }
      AVAudioFormat *format = [[AVAudioFormat alloc] initWithCommonFormat:AVAudioPCMFormatInt16 sampleRate:16000 channels:1 interleaved:YES];
      AVAudioConverter *converter = [[AVAudioConverter alloc] initFromFormat:input toFormat:format];
      if (input.sampleRate <= 0 || input.channelCount == 0 || !converter) { [audio setActive:NO error:nil]; reject(@"MIC_FAILED", @"当前麦克风不可用", nil); return; }
      self.engine = engine;
      __block uint64_t samples = 0;
      __weak AudioCapture *weakSelf = self;
      [engine.inputNode installTapOnBus:0 bufferSize:2048 format:input block:^(AVAudioPCMBuffer *buffer, AVAudioTime *when) {
        AVAudioFrameCount capacity = (AVAudioFrameCount)ceil(buffer.frameLength * 16000.0 / input.sampleRate) + 64;
        AVAudioPCMBuffer *pcm = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:capacity];
        __block BOOL used = NO;
        NSError *conversionError = nil;
        [converter convertToBuffer:pcm error:&conversionError withInputFromBlock:^AVAudioBuffer *(AVAudioPacketCount count, AVAudioConverterInputStatus *status) {
          if (used) { *status = AVAudioConverterInputStatus_NoDataNow; return nil; }
          used = YES; *status = AVAudioConverterInputStatus_HaveData; return buffer;
        }];
        if (conversionError) { dispatch_async(dispatch_get_main_queue(), ^{ if (weakSelf.micGeneration == request) [weakSelf interruptInput:@"麦克风格式转换失败，请重新开始"]; }); return; }
        if (!pcm.frameLength) return;
        NSData *bytes = [NSData dataWithBytes:pcm.int16ChannelData[0] length:pcm.frameLength * 2];
        double sum = 0; const int16_t *values = (const int16_t *)bytes.bytes;
        for (NSUInteger i = 0; i < pcm.frameLength; i++) { double value = values[i] / 32768.0; sum += value * value; }
        double offset = samples / 16.0, level = MIN(1.0, sqrt(sum / pcm.frameLength)); samples += pcm.frameLength;
        dispatch_async(dispatch_get_main_queue(), ^{
          AudioCapture *owner = weakSelf;
          if (owner.engine == engine && owner.micGeneration == request) [owner emit:@"MicFrame" body:@{@"pcm": [bytes base64EncodedStringWithOptions:0], @"offsetMs": @(offset), @"level": @(level)}];
        });
      }];
      if (![engine startAndReturnError:&error]) { [self stopInput]; reject(@"MIC_FAILED", @"无法开启麦克风，请检查设备后重试", error); return; }
      UIApplication.sharedApplication.idleTimerDisabled = YES; resolve(nil);
    });
  }];
}
RCT_REMAP_METHOD(stopMic, stopMicWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) { [self stopInput]; resolve(nil); }

- (void)closeTransport { self.generation++; [self.heartbeat invalidate]; self.heartbeat = nil; [self.wire cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil]; self.wire = nil; [self.session invalidateAndCancel]; self.session = nil; self.pendingBytes = 0; }
- (void)wireFailed:(NSUInteger)generation {
  if (generation != self.generation) return;
  NSString *identifier = self.wireId;
  [self interruptInput:@"网络中断，麦克风已关闭，请重新连接后继续"];
  [self closeTransport]; [self emit:@"TranslationWire" body:@{@"id": identifier ?: @"", @"type": @"closed", @"data": @""}];
}
- (void)receive:(NSUInteger)generation {
  __weak AudioCapture *weakSelf = self;
  [self.wire receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      AudioCapture *owner = weakSelf;
      if (!owner || generation != owner.generation) return;
      if (error) { [owner wireFailed:generation]; return; }
      if (message.type == NSURLSessionWebSocketMessageTypeString) [owner emit:@"TranslationWire" body:@{@"id": owner.wireId, @"type": @"message", @"data": message.string}];
      [owner receive:generation];
    });
  }];
}
RCT_EXPORT_METHOD(connectWire:(NSString *)identifier url:(NSString *)url token:(NSString *)token resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  [self closeTransport]; NSURL *address = [NSURL URLWithString:url];
  if (![@[@"ws", @"wss"] containsObject:address.scheme.lowercaseString]) { reject(@"WIRE", @"翻译地址无效", nil); return; }
  self.wireId = identifier; self.lastSent = NSDate.timeIntervalSinceReferenceDate;
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:address]; request.timeoutInterval = 15;
  [request setValue:[@"Bearer " stringByAppendingString:token] forHTTPHeaderField:@"Authorization"];
  NSURLSessionConfiguration *config = NSURLSessionConfiguration.ephemeralSessionConfiguration;
  self.session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:NSOperationQueue.mainQueue];
  self.wire = [self.session webSocketTaskWithRequest:request]; [self.wire resume]; resolve(nil);
}
- (void)URLSession:(NSURLSession *)session webSocketTask:(NSURLSessionWebSocketTask *)task didOpenWithProtocol:(NSString *)protocol {
  if (task != self.wire) return;
  [self emit:@"TranslationWire" body:@{@"id": self.wireId, @"type": @"open", @"data": @""}];
  NSUInteger generation = self.generation; [self receive:generation];
  __weak AudioCapture *weakSelf = self;
  self.heartbeat = [NSTimer scheduledTimerWithTimeInterval:15 repeats:YES block:^(NSTimer *timer) {
    AudioCapture *owner = weakSelf; if (!owner || generation != owner.generation) return;
    if (owner.pendingBytes && NSDate.timeIntervalSinceReferenceDate - owner.lastSent > 15) { [owner wireFailed:generation]; return; }
    [owner.wire sendPingWithPongReceiveHandler:^(NSError *error) { if (error) dispatch_async(dispatch_get_main_queue(), ^{ [weakSelf wireFailed:generation]; }); }];
  }];
}
- (void)URLSession:(NSURLSession *)session webSocketTask:(NSURLSessionWebSocketTask *)task didCloseWithCode:(NSURLSessionWebSocketCloseCode)code reason:(NSData *)reason { if (task == self.wire) [self wireFailed:self.generation]; }
- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error { if (error && task == self.wire) [self wireFailed:self.generation]; }
- (void)send:(NSURLSessionWebSocketMessage *)message bytes:(NSUInteger)count {
  if (!self.wire) return;
  NSUInteger generation = self.generation;
  if (self.pendingBytes + count > 128 * 1024) { [self wireFailed:generation]; return; }
  self.pendingBytes += count; __weak AudioCapture *weakSelf = self;
  [self.wire sendMessage:message completionHandler:^(NSError *error) { dispatch_async(dispatch_get_main_queue(), ^{
    AudioCapture *owner = weakSelf; if (!owner || generation != owner.generation) return;
    owner.pendingBytes -= MIN(owner.pendingBytes, count); owner.lastSent = NSDate.timeIntervalSinceReferenceDate;
    if (error) [owner wireFailed:generation];
  }); }];
}
RCT_EXPORT_METHOD(sendWire:(NSString *)text) { [self send:[[NSURLSessionWebSocketMessage alloc] initWithString:text] bytes:[text lengthOfBytesUsingEncoding:NSUTF8StringEncoding]]; }
RCT_EXPORT_METHOD(sendAudio:(NSString *)encoded) { NSData *data = [[NSData alloc] initWithBase64EncodedString:encoded options:0]; if (data) [self send:[[NSURLSessionWebSocketMessage alloc] initWithData:data] bytes:data.length]; }
RCT_EXPORT_METHOD(closeWire) { [self closeTransport]; }

- (NSDictionary *)tokenQuery { return @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword, (__bridge id)kSecAttrService: @"com.yiyan.mobile", (__bridge id)kSecAttrAccount: @"auth_token"}; }
RCT_EXPORT_METHOD(getPreference:(NSString *)key resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (![key isEqualToString:@"auth_token"]) { resolve([NSUserDefaults.standardUserDefaults stringForKey:[@"yiyan." stringByAppendingString:key]]); return; }
  NSMutableDictionary *query = [[self tokenQuery] mutableCopy]; query[(__bridge id)kSecReturnData] = @YES;
  CFTypeRef value = NULL; OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &value);
  if (status == errSecItemNotFound) { resolve(nil); return; }
  if (status != errSecSuccess) { reject(@"STORAGE", @"暂时无法读取登录信息，请解锁设备后重试", nil); return; }
  resolve([[NSString alloc] initWithData:(__bridge_transfer NSData *)value encoding:NSUTF8StringEncoding]);
}
RCT_EXPORT_METHOD(storePreference:(NSString *)key value:(NSString *)value resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (![key isEqualToString:@"auth_token"]) { [NSUserDefaults.standardUserDefaults setObject:value forKey:[@"yiyan." stringByAppendingString:key]]; resolve(nil); return; }
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)[self tokenQuery], (__bridge CFDictionaryRef)@{(__bridge id)kSecValueData: data});
  if (status == errSecItemNotFound) { NSMutableDictionary *query = [[self tokenQuery] mutableCopy]; query[(__bridge id)kSecValueData] = data; query[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly; status = SecItemAdd((__bridge CFDictionaryRef)query, NULL); }
  if (status == errSecSuccess) resolve(nil); else reject(@"STORAGE", @"无法保存登录信息", nil);
}
RCT_EXPORT_METHOD(removePreference:(NSString *)key resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if ([key isEqualToString:@"auth_token"]) { OSStatus status = SecItemDelete((__bridge CFDictionaryRef)[self tokenQuery]); if (status != errSecSuccess && status != errSecItemNotFound) { reject(@"STORAGE", @"无法清除登录信息", nil); return; } }
  else [NSUserDefaults.standardUserDefaults removeObjectForKey:[@"yiyan." stringByAppendingString:key]];
  resolve(nil);
}
RCT_EXPORT_METHOD(copyText:(NSString *)text resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) { UIPasteboard.generalPasteboard.string = text; resolve(nil); }
- (NSURL *)directory:(NSString *)name {
  NSURL *url = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[@"yiyan-" stringByAppendingString:name] isDirectory:YES];
  [NSFileManager.defaultManager createDirectoryAtURL:url withIntermediateDirectories:YES attributes:nil error:nil]; return url;
}
- (NSURL *)exportText:(NSString *)name text:(NSString *)text error:(NSError **)error {
  NSString *safe = name.lastPathComponent; if (!safe.length) safe = @"译言.txt";
  NSURL *url = [[self directory:@"exports"] URLByAppendingPathComponent:[NSUUID.UUID.UUIDString stringByAppendingFormat:@"-%@", safe]];
  return [text writeToURL:url atomically:YES encoding:NSUTF8StringEncoding error:error] ? url : nil;
}
RCT_EXPORT_METHOD(pickDocument:(NSArray<NSString *> *)types resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.documentResolve) { reject(@"BUSY", @"请先完成当前文件操作", nil); return; }
  NSMutableArray<UTType *> *allowed = [NSMutableArray new];
  for (NSString *type in types) {
    UTType *value = [type isEqualToString:@"image/*"] ? UTTypeImage : [type isEqualToString:@"audio/*"] ? UTTypeAudio : [type isEqualToString:@"video/*"] ? UTTypeMovie : [type isEqualToString:@"text/*"] ? UTTypeText : [UTType typeWithMIMEType:type];
    [allowed addObject:value ?: UTTypeData];
  }
  UIViewController *presenter = RCTPresentedViewController(); if (!presenter) { reject(@"PICK", @"请回到译言后选择文件", nil); return; }
  self.documentResolve = resolve; self.documentReject = reject; self.exporting = NO;
  UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:allowed asCopy:YES]; picker.delegate = self; picker.allowsMultipleSelection = NO;
  [presenter presentViewController:picker animated:YES completion:nil];
}
RCT_EXPORT_METHOD(exportFile:(NSString *)name text:(NSString *)text resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (self.documentResolve) { reject(@"BUSY", @"请先完成当前文件操作", nil); return; }
  NSError *error = nil; NSURL *url = [self exportText:name text:text error:&error];
  UIViewController *presenter = RCTPresentedViewController(); if (!url || !presenter) { if (url) [NSFileManager.defaultManager removeItemAtURL:url error:nil]; reject(@"EXPORT", @"无法准备导出文件", error); return; }
  self.pendingExport = url;
  self.documentResolve = resolve; self.documentReject = reject; self.exporting = YES;
  UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForExportingURLs:@[url] asCopy:YES]; picker.delegate = self; [presenter presentViewController:picker animated:YES completion:nil];
}
- (void)cleanExport { if (self.pendingExport) [NSFileManager.defaultManager removeItemAtURL:self.pendingExport error:nil]; self.pendingExport = nil; }
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller { [self cleanExport]; if (self.documentResolve) self.documentResolve(nil); self.documentResolve = nil; self.documentReject = nil; }
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
  RCTPromiseResolveBlock resolve = self.documentResolve; RCTPromiseRejectBlock reject = self.documentReject; BOOL exporting = self.exporting;
  self.documentResolve = nil; self.documentReject = nil; [self cleanExport]; if (!resolve) return;
  NSURL *url = urls.firstObject; if (!url) { resolve(nil); return; }
  if (exporting) { resolve(url.absoluteString); return; }
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    BOOL scoped = [url startAccessingSecurityScopedResource]; NSError *error = nil;
    NSDictionary *attrs = [NSFileManager.defaultManager attributesOfItemAtPath:url.path error:&error];
    if (!attrs || [attrs[NSFileSize] unsignedLongLongValue] > 100 * 1024 * 1024) { if (scoped) [url stopAccessingSecurityScopedResource]; reject(@"PICK", @"文件无法读取或超过 100 MB", error); return; }
    NSURL *local = [[self directory:@"imports"] URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
    BOOL copied = [NSFileManager.defaultManager copyItemAtURL:url toURL:local error:&error]; if (scoped) [url stopAccessingSecurityScopedResource];
    if (!copied) { reject(@"PICK", @"无法读取文件，请重新选择", error); return; }
    UTType *type = [UTType typeWithFilenameExtension:url.pathExtension];
    resolve(@{@"uri": local.absoluteString, @"name": url.lastPathComponent, @"type": type.preferredMIMEType ?: @"application/octet-stream", @"size": attrs[NSFileSize]});
  });
}
RCT_EXPORT_METHOD(readText:(NSString *)uri resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSURL *url = [NSURL URLWithString:uri]; NSString *prefix = [[[self directory:@"imports"] URLByResolvingSymlinksInPath].path stringByAppendingString:@"/"];
  if (!url.isFileURL || ![url.URLByResolvingSymlinksInPath.path hasPrefix:prefix]) { reject(@"READ", @"文件不可访问", nil); return; }
  NSError *error = nil; NSNumber *size = nil; [url getResourceValue:&size forKey:NSURLFileSizeKey error:&error];
  if (!size || size.unsignedLongLongValue > 128 * 1024) { reject(@"READ", @"字幕文件过大或无法读取", error); return; }
  NSString *value = [NSString stringWithContentsOfURL:url encoding:NSUTF8StringEncoding error:&error];
  if (value) resolve([value hasPrefix:@"\uFEFF"] ? [value substringFromIndex:1] : value); else reject(@"READ", @"请使用 UTF-8 编码的字幕文件", error);
}
RCT_EXPORT_METHOD(discardFile:(NSString *)uri resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSURL *url = [NSURL URLWithString:uri]; NSString *prefix = [[[self directory:@"imports"] URLByResolvingSymlinksInPath].path stringByAppendingString:@"/"];
  if (url.isFileURL && [url.URLByResolvingSymlinksInPath.path hasPrefix:prefix]) [NSFileManager.defaultManager removeItemAtURL:url error:nil]; resolve(nil);
}
RCT_EXPORT_METHOD(shareTextFile:(NSString *)name text:(NSString *)text resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  NSError *error = nil; NSURL *url = [self exportText:name text:text error:&error]; UIViewController *presenter = RCTPresentedViewController();
  if (!url || !presenter) { if (url) [NSFileManager.defaultManager removeItemAtURL:url error:nil]; reject(@"SHARE", @"无法准备分享文件", error); return; }
  UIActivityViewController *sheet = [[UIActivityViewController alloc] initWithActivityItems:@[url] applicationActivities:nil];
  sheet.popoverPresentationController.sourceView = presenter.view;
  sheet.popoverPresentationController.sourceRect = CGRectMake(CGRectGetMidX(presenter.view.bounds), CGRectGetMidY(presenter.view.bounds), 1, 1);
  sheet.completionWithItemsHandler = ^(UIActivityType activity, BOOL completed, NSArray *items, NSError *failure) { [NSFileManager.defaultManager removeItemAtURL:url error:nil]; if (failure) reject(@"SHARE", @"分享失败", failure); else resolve(nil); };
  [presenter presentViewController:sheet animated:YES completion:nil];
}
RCT_REMAP_METHOD(overlayAllowed, overlayAllowedWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) { resolve(@NO); }
RCT_REMAP_METHOD(requestOverlay, requestOverlayWithResolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) { reject(@"UNSUPPORTED", @"iOS 请使用 App 内全屏字幕", nil); }
RCT_EXPORT_METHOD(setOverlay:(BOOL)enabled resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) { if (enabled) reject(@"UNSUPPORTED", @"iOS 请使用 App 内全屏字幕", nil); else resolve(nil); }
RCT_EXPORT_METHOD(updateOverlay:(NSString *)source target:(NSString *)target size:(double)size bilingual:(BOOL)bilingual) {}
- (void)invalidate { [self stopInput]; [self closeTransport]; [self cleanExport]; [NSNotificationCenter.defaultCenter removeObserver:self]; if (self.documentReject) self.documentReject(@"CLOSED", @"文件操作已取消", nil); self.documentResolve = nil; self.documentReject = nil; [super invalidate]; }
@end
