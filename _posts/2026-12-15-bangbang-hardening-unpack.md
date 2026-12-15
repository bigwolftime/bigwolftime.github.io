---
layout: post
title: 邦邦加固脱壳与静态分析实践
date: 2026-12-15
Author: bwt
categories: 笔记
tags: [Android, 脱壳, 加固, Frida]
comments: true
toc: true
---

记录一次针对邦邦加固（SecNeo DexHelper）的脱壳与代码分析过程。

整体思路是：先静态还原壳 so，再在运行时把业务 dex dump 出来，最后回到 Java/Kotlin 层分析接口、签名和业务逻辑。

样本 app 的版本为 `9.3.0.0`（versionCode `189`）。APK 里的 `classes.dex` 只保留了 7 个壳类，业务 dex 全部在运行时加载。

<!--break-->

## 一、判断加固类型

拿到一个 APK 后，先看 `classes.dex` 里有多少类。如果只能看到少量壳类，而业务类都不在明文 dex 里，基本可以确定做了 dex 整体加固。

常见的加固特征：

* classes.dex 只有少量类
* Application 被替换成壳的入口类
* appComponentFactory 被替换
* lib/arm64-v8a/libDexHelper.so 存在
* 业务代码在运行时由壳解密/解压后加载

其中, 邦邦加固的典型结构是：

```text
Application.attachBaseContext()
  -> 加载 libDexHelper.so
  -> JNI_OnLoad
  -> 解密/解压业务 dex
  -> InMemoryDexClassLoader / DexFileLoader 加载
```

从样本 apk 的明文 dex 里能看到这些类：

```text
<包名>.R
<包名>.AP
<包名>.AW
<包名>.CP
<包名>.H
<包名>.a
<包名>.DebugProbesKt
```

再结合解码 APK 的 AndroidManifest.xml，可以看到 <application> 节点上有两个关键属性：

```xml
<application
android:name="<包名>.AW"
android:appComponentFactory="<包名>.AP" />
```

其中:

* android:name 指定 Application 类
* android:appComponentFactory 指定组件工厂类

因此可以判断出: AW 是壳替换后的 Application 入口，AP 是壳替换后的 appComponentFactory, 并且 AW.attachBaseContext() 会加载 DexHelper，因此可以确认它们是壳入口类，而不是业务类。


### 1.1 AndroidManifest.xml 的解析

样本 APK 里的 AndroidManifest.xml 不是纯文本，而是二进制 XML（AXML）, 它通常没有加密。

AXML 文件头是 ResChunk_header 结构：

```shell
type        uint16
headerSize  uint16
size        uint32
```

Android 设备基本都是小端，所以文件开头是：

```shell
03 00 08 00  <4 字节文件大小>
```

按小端解释就是 type=0x0003、headerSize=0x0008；如果按大端读，会变成 0x0300 和 0x0008，对不上。
后面依次是字符串池（0x0001）、资源映射（0x0180）、开始/结束命名空间（0x0100/0x0101）、开始/结束元素（0x0102/0x0103）等 chunk。

字符串池里的字符串可能是 UTF-8 或 UTF-16 编码，具体看 flags；android:name 这类属性值就存在字符串池里，所以 strings 有时能看到类名，但看不到完整的元素和属性结构。

AXML 常用的解码方式：

```shell
# aapt2
aapt2 dump xmltree app.apk --file AndroidManifest.xml

# apkanalyzer
apkanalyzer manifest print app.apk

# apktool
apktool d app.apk -o out

# 直接看 AXML 头
unzip -p app.apk AndroidManifest.xml | xxd -l 16
```

用 REA 也可以直接拿解码后的 manifest：

```shell
rea decode-android-resources app.apk
```

或者：

```shell
rea inspect-android-package app.apk --detail complete
```

decode-android-resources 会解码 manifest、metadata 和字符串资源；inspect-android-package 会返回解码后的 manifest 和组件信息。

如果输出超过预算，可以用 --detail summary --evidence_output 保存完整证据，再用 inspect-analysis-view 分页读。

> 少数加固会对 manifest 做混淆、伪造或运行时修正，但最终仍要落成系统能解析的 AXML；如果常规工具解不出来，可以再考虑 apktool、REA 或运行时 dumpsys package 对照。


## 二、静态还原壳 so

### 2.1 不要直接套模板偏移

网上很多文章会给出 `payload_offset`、`payload_size`、`xor_key` 之类的固定值。这些值只对作者手里的样本有效，换一个版本就可能变。

正确做法是：

1. 用 `readelf`、`xxd`、`objdump` 或 IDA/Ghidra 看 `libDexHelper.so` 的 ELF 结构。
2. 找壳的初始化入口，通常是 `DT_INIT_ARRAY` 或某个可执行 stub。
3. 从 stub 里找描述符结构，读出 payload 的偏移、长度、解压后大小。
4. 复写解压算法，把 payload 解出来。
5. 把解压结果回填到原 so，得到可继续分析的 so。

有些样本的 ELF section/dynamic 元数据会被污染，直接按 `DT_INIT_ARRAY` 找入口会失败。这时可以找额外的 RX stub，或者从 `JNI_OnLoad` 反推。

### 2.2 找 payload 描述符

一个典型的 stub 头部会包含类似这样的信息：

```text
stub 文件偏移: 0x103078
stub 虚拟地址: 0x128078
payload 偏移:   0x2cf68
payload 长度:   0x5bee2
解压后大小:     0xcbcbc
```

本文样本的 `libDexHelper.so` 大小是 `1,066,349` 字节，payload 解压后是 `834,748` 字节（`0xcbcbc`），解压后 payload 的 SHA-256 是：

```text
7ef127441317509ed68b4467c75645162b2ae5a6492a1b916d7dd4782048785d
```

可以直接看 stub 头部的字节：

```bash
xxd -s 0x103070 -l 64 libDexHelper.so
```

输出里能看到 `980d`、`7880 1200`、`68cf 0200` 这些字段，分别对应描述符偏移、stub 虚拟地址和 payload 偏移。分析时不要只记数字，要回到反汇编里确认每个字段是怎么被使用的。

这些值不是猜的，而是从 stub 指令和描述符表里算出来的。比如 stub 会先拿到自己的运行时地址，再加上一个固定偏移，指向描述符；描述符里再记录 payload 的偏移和长度。

分析时可以把 stub 反汇编出来，重点看：

```text
adrp/add 计算基址
ldr 读取描述符字段
sub/add 计算 payload 偏移
bl 调用解压函数
```

### 2.3 复写解压算法

壳里的解压算法通常是 LZ 类算法，不一定和 zlib 完全一样。最稳妥的方式是照着汇编复写，或者用 Unicorn 模拟执行。

下面是一个简化后的 Python 解压骨架，重点是理解“按位读、查距离、拷贝”的流程：

```python
def decompress(src, max_out=0x2000000):
    out = bytearray(max_out)
    out_pos = 0
    src_pos = 0
    bit_buf = 0
    bit_count = 0
    distance = 1

    def get_bit():
        nonlocal bit_buf, bit_count, src_pos
        if bit_count == 0:
            bit_buf = (src[src_pos] << 1) + 1
            src_pos += 1
            bit_count = 8
        bit_count -= 1
        return (bit_buf >> bit_count) & 1

    while True:
        if get_bit():
            out[out_pos] = src[src_pos]
            src_pos += 1
            out_pos += 1
            continue

        # 读长度/距离，具体编码按样本汇编实现
        length = 1
        while True:
            length = (length << 1) + get_bit()
            if get_bit():
                break

        if length == 2:
            length = get_bit()
        else:
            length = ((length << 8) - 0x300 + src[src_pos]) & 0xffffffff
            src_pos += 1
            if length == 0xffffffff:
                break
            distance = (length >> 1) + 1
            length = (length & 1) ^ 1

        length = (length << 1) + get_bit()
        if length == 0:
            length = 1
            while True:
                length = (length << 1) + get_bit()
                if get_bit():
                    break
            length += 2

        src_pos2 = out_pos - distance
        out[out_pos] = out[src_pos2]
        out_pos += 1
        if distance > 0x500:
            length += 1
        for i in range(length):
            out[out_pos + i] = out[src_pos2 + 1 + i]
        out_pos += length

    return bytes(out[:out_pos])
```

实际样本里可能还有 `start` 偏移、状态码、边界检查等细节，需要结合汇编调整。解压完成后先看文件头：

```text
7f 45 4c 46  -> ELF
64 65 78 0a  -> dex
```

### 2.4 回填与验证

把解压结果写回原 so 的 payload 偏移处：

```python
data = bytearray(open("libDexHelper.so", "rb").read())
payload = decompress(data[0x2cf68:0x2cf68 + 0x5bee2])
data[0x2cf68:0x2cf68 + len(payload)] = payload
open("libDexHelper_decompressed.so", "wb").write(data)
```

验证方式：

```text
文件大小是否合理
ELF 头是否完整
能否被 readelf/objdump 正常解析
字符串里是否出现 JNI_OnLoad、DexFileLoader、InMemoryDexClassLoader 等符号
```

还原后的 so 里通常能看到大量之前被隐藏的字符串，比如：

```text
JNI_OnLoad
DexFileLoader
Anonymous-DexFile
InMemoryDexClassLoader
classes.dex
/proc/self/maps
/proc/%ld/status
TracerPid
frida_agent_main
```

这些字符串就是后续分析反调试和 dex 加载逻辑的线索。

把本文样本的 payload 回填后，再和旧版本已还原的 so 对比，会发现一个有意思的现象：

```text
payload SHA-256 完全一致
so 文件大小相同：1,066,349
差异字节：5,275
差异区间：32 段
第一处差异：0xfec49（在 payload 结束位置 0xf8c24 之后）
```

也就是说，壳的核心代码和 payload 没有变化，差异集中在 payload 之后的尾部元数据。分析时不要看到 so 哈希变了就以为壳升级了，先把 payload 单独解出来比对。

## 三、运行时脱壳

### 3.1 启动链路

静态还原壳 so 只是看清壳逻辑，真正拿业务 dex 还是要让 App 跑起来。

典型启动链路：

```text
attachBaseContext()
  -> System.loadLibrary("DexHelper")
  -> JNI_OnLoad
  -> 解密/解压业务 dex
  -> InMemoryDexClassLoader / DexFileLoader
  -> 业务 Application 初始化
```

可以在这些位置下 hook：

```text
JNI_OnLoad
android_dlopen_ext
InMemoryDexClassLoader 构造函数
DexFileLoader.openDex
DexFile.loadDex
```

如果只想 dump dex，可以直接扫描进程内存里的 `dex\n` magic，再按 dex header 里的 `file_size` 截断保存。

本文样本运行时 dump 出了 50 个 dex，业务类里能看到 `HAApplication`、`WelcomeActivity`、`WeatherActivity` 这些入口。说明壳已经把业务 dex 解出来并交给 ART 加载，剩下的工作就是 dump 和修复。

### 3.2 反调试与环境检测

邦邦壳里常见的检测字符串：

```text
frida_agent_main
gum-js-
TracerPid
/proc/self/maps
/proc/%ld/task
/proc/%ld/status
/proc/%ld/net
zygisk
substrate
dexposed
DexposedBridge
su/bin
ro.debuggable
android/os/Debug
```

本文样本的 `libDexHelper.so` 解压后能看到上面这些字符串；另外 `libdexjni.so` 里能看到 `Fort`、`/fort/an`、`/proc/self/maps`，`libzxprotect.so` 里能看到 `/proc/self/maps`、`isDebug`、`setDebug`。所以不要只分析 `libDexHelper.so`，其他 so 也要过一遍字符串和导出符号。

对应含义：

- `frida_agent_main`、`gum-js-`：扫描 Frida/Gum 特征。
- `/proc/self/maps`：查注入 so、gadget、hook 框架。
- `/proc/%ld/task`：枚举线程，查 Frida 线程名。
- `/proc/%ld/status`：查 `TracerPid`。
- `/proc/%ld/net`：查本地端口，可能用于发现 Frida server。
- `zygisk`、`substrate`、`dexposed`：查常见 hook/root 环境。
- `su/bin`、`ro.debuggable`：查 root 和调试环境。

绕过思路：

1. 隐藏 Frida server 的进程名、端口、落地路径。
2. 不要用默认端口，不要用明显的 `frida-server` 文件名。
3. 尽量在前台 attach，选对主进程 PID。
4. 用 Florida 或类似工具隐藏 Frida 特征。
5. 必要时 hook `/proc` 读取函数，过滤掉 `frida`、`gum` 等关键字。
6. 如果只是 dump dex，可以尽量缩短 attach 时间，减少被检测窗口。

### 3.3 多进程与 attach 姿势

实际调试时容易遇到几个问题：

```text
同名进程有多个 PID
App 退到后台后被 freezer 冻结
直接按进程名 attach 选错 PID
attach 时进程处于 do_freezer_trap，超时
```

建议流程：

```bash
adb shell am start -n <入口 Activity>
adb shell pidof <进程名>
adb shell cat /proc/<pid>/status | grep -E 'Name|State|TracerPid|Threads'
frida -H 127.0.0.1:<port> -p <pid> -l hook.js
```

先确认主 PID，再 attach，不要直接依赖进程名。

### 3.4 dump dex 与修复

常用方式：

```bash
frida-dexdump -U -f <进程名> --sleep 15 -d -o dump_output
```

或者自己写 Frida 脚本扫描内存：

```javascript
const ranges = Process.enumerateRanges('r--');
for (const range of ranges) {
  const p = range.base;
  const size = range.size;
  const magic = p.readByteArray(4);
  // 判断是否为 64 65 78 0a
}
```

dump 出来的 dex 可能有以下问题：

```text
checksum 不对
signature 不对
file_size 不对
dump 范围偏大或偏小
header 被壳改过
```

修复思路：

```python
import hashlib
import struct
import zlib

data = bytearray(open("classes.dex", "rb").read())
struct.pack_into("<I", data, 32, len(data))
data[12:32] = hashlib.sha1(data[32:]).digest()
struct.pack_into("<I", data, 8, zlib.adler32(data[12:]) & 0xffffffff)
open("classes_fixed.dex", "wb").write(data)
```

如果 jadx 能正常打开，不修也能读；如果遇到 checksum/file_size 报错，再按上面顺序修。

## 四、脱壳后的代码分析

### 4.1 找 API 定义

业务 dex 拿到后，优先搜 Retrofit 注解：

```text
@GET
@POST
@Path
@Query
@QueryMap
@Body
baseUrl
```

接口定义通常长这样：

```java
@GET("v1/items/{id}")
Observable<Response<ItemResponse>> item(
    @Path("id") String id
);
```

路径里的参数名和实际调用点要对应起来看。比如路径里的档位参数可能不是所有值都受服务端支持，客户端可能请求一个更大的档位，再在 Converter 里截断。

本文样本里，混淆后的接口类 `b` 定义了这些方法：

```java
@GET("nowcast_cn/v3/basic")
Observable<Around> A(@Query(encoded = true, value = "q") String q);

@GET("locations/v1/cities/geoposition/search")
Observable<Station> D(@QueryMap(encoded = true) Map<String, Object> map);

@GET("forecasts/v1/hourly/{hournum}hour/{locationKey}")
Observable<Response<HourlyResponse>> H(
    @Path("hournum") String hournum,
    @Path("locationKey") String locationKey
);

@GET("forecasts/v1/daily/{daynum}day/{locationKey}")
Observable<DailyResponse> M(
    @Path("daynum") String daynum,
    @Path("locationKey") String locationKey
);
```

再顺着调用点看：

```text
类 e 的 i()：把经纬度拼成 q=lat,lng，调用 D()
类 j 的 t()：把经纬度格式化成两位小数，调用 A()
类 j 的 R()：调用 H(hournum, locationKey)
类 j 的 B()/C()：调用 M(daynum, locationKey)
```

这样就能把“接口定义”和“实际请求参数”对应起来，而不是只停留在注解上。

### 4.2 找签名与拦截器

很多接口的鉴权不在 Retrofit 方法里，而是在 OkHttp Interceptor 里统一追加。

重点看：

```text
Interceptor.intercept()
Request.newBuilder()
addQueryParameter()
addHeader()
HmacMD5 / HmacSHA1 / MD5
Base64
时间戳格式化
```

一个常见的签名结构：

```text
requestDate = UTC 时间，按 10 分钟粒度截断
publicKey   = apiKey + "\r\n" + type + "\r\n" + requestDate
accessKey   = Base64(HmacMD5(publicKey, secret))
```

本文样本的拦截器类 `a` 里，参数是这么加的：

```text
apikey=89ef7b7d58c2422daeeff832e2e7bc58
requestDate=<UTC yyyyMMddkkmm 去掉最后一位>
accessKey=Base64(HmacMD5(apiKey + "\r\n" + type + "\r\n" + requestDate, secret))
language=zh-cn
details=true
metric=true        # 仅 type == "forecasts"
```

其中 `secret` 是 `j7FCp2EbWEOtLrzPIqDqgA==`，`type` 取值为 `locations`、`nowcast_cn`、`forecasts`。签名工具类 `a` 的 `b(String, String)` 方法就是标准的 `HmacMD5`。

注意：只 hook `OkHttpClient.newCall()` 可能看不到最终 URL，因为 Interceptor 会在后面追加参数。要看最终请求，可以 hook：

```text
Interceptor.intercept()
CallServerInterceptor.intercept()
response.request().url()
```

### 4.3 方法抽取

有些业务方法会被抽到 native 层，Java 反编译后只能看到类似：

```java
return JniLib.cV(context, arg);
```

这类方法静态看不了实现，需要：

1. 在 native 库里找 `JniLib` 对应的导出符号。
2. 用 IDA/Ghidra 分析参数和返回值。
3. 或者运行时 hook 这个 native 方法，直接看入参和返回值。

邦邦加固常见的是 Fort/andjni 这一类方法抽取，壳 so 里能看到 `Fort`、`/fort/an` 等字符串。

本文样本里不少 UI 和业务方法反编译后只剩类似 `JniLib.cV(context, station)` 的调用，方法体已经不在 dex 里。这类方法要么去 native 库里找导出符号，要么运行时 hook 看入参和返回值。

有些样本还会带 `libdexjni.so`、`libzxprotect.so` 等额外 native 库，里面同样能看到 `/proc/self/maps`、`isDebug` 等字符串。分析时不要只盯着 `libDexHelper.so`，先把所有 so 的导出符号和可疑字符串过一遍。

### 4.4 动态验证

静态分析只能给出方向，最终还是要跑起来验证。

常用 hook 点：

```text
OkHttpClient.newCall()
Interceptor.intercept()
Retrofit 接口方法
Converter.convert()
SharedPreferences 读写
Application.onCreate()
```

验证时重点看：

```text
最终请求 URL
query 参数
请求头
响应 JSON
解析后的模型字段
```

本文样本实际验证到的几个点：

```text
geoposition/search?q=39.92,116.41 -> 200，返回 Key=57460
nowcast_cn/v3/basic?q=39.92,116.41 -> 200，HourlyForecastsNext2H 2 条，Intensity 20 个点
forecasts/v1/hourly/48hour/57460 -> 404
forecasts/v1/hourly/72hour/57460 -> 200，返回 72 条
forecasts/v1/daily/45day/57460 -> 200，返回 45 条
```

`48hour` 返回 404，但 `72hour` 正常，客户端 Converter 里又只保留前 49 条。这就是典型的“服务端档位 + 客户端截断”组合，只看接口路径很容易误判。

## 五、工具清单

```text
apktool       解资源、看 manifest
jadx          反编译 dex
REA           批量看类、方法、反编译证据
frida         hook 和运行时调试
frida-dexdump  dump 内存 dex
IDA / Ghidra  分析壳 so 和 native 方法
readelf/xxd/objdump  看 ELF 和 stub
Python        复写解压算法、修复 dex
```

## 六、常见坑

1. **直接套固定偏移**：不同版本的壳 so 偏移可能不同，必须从 stub/描述符重新算。
2. **只看静态 dex**：加固后业务类不在明文 dex 里，必须运行时 dump。
3. **只 hook `newCall()`**：Interceptor 追加的参数看不到，要看最终 `response.request().url()`。
4. **attach 选错进程**：同名多 PID、后台 freezer 都会导致 attach 失败。
5. **忽略反调试**：Frida 特征、`/proc` 扫描、root 检测都可能让 App 闪退。
6. **dump 后不修 dex**：checksum/file_size 不对时，jadx 可能打不开。
7. **把壳 so 当普通 so 分析**：ELF 元数据可能被污染，section/dynamic 不一定可信。

## 七、总结

邦邦加固的脱壳可以拆成三步：

```text
静态还原 libDexHelper.so
  -> 运行时 dump 业务 dex
  -> 修复 dex 并反编译分析
```

核心不是记住某个偏移，而是理解壳的结构：

```text
stub -> 描述符 -> payload -> 解压 -> 回填
```

以及运行时加载链路：

```text
loadLibrary -> JNI_OnLoad -> 解密/解压 -> InMemoryDexClassLoader
```

拿到业务 dex 后，再按“接口定义 -> 拦截器/签名 -> Converter -> 动态验证”的顺序分析，基本就能把 API 和业务逻辑串起来。
