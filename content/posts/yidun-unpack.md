---
title: 网易易盾一代脱壳实战：不 patch 壳，抢在退出前冻住进程
date: 2026-12-15
author: bwt
categories: 笔记
tags: [Android, 脱壳, 加固, 网易易盾]
comments: true
toc: true
draft: true
---

## 0. 背景

最近分析了一个网易易盾一代加固的 Android App。目标很明确：拿到业务 dex，看看里面的登录、车辆查询、车辆开关和配置接口。

这个 App 的壳有几个典型特征：

- 原包 `classes.dex` 有 55MB，但里面只有 31 个壳类。
- 真正的业务 dex 被加密后追加在 `classes.dex` 末尾，一共 7 个 blob。
- 壳 so 是自定义 ELF，`.text` 只有 16 字节，真代码放在 `.gnu.fragment`，运行时再填到 `.gnu.stub`，静态 xref 基本断掉。
- App 启动后，壳会把业务 dex 解密到 `.cache/classes.dex`，加载完再删掉。
- 一旦检测到 App 是 debuggable，壳会主动退出，退出码 28，大概 1.2 秒就结束。

所以常规思路都不太顺：

- 静态解密 7 个 blob：不是简单 XOR，壳 so 又难逆。
- Frida attach：shell 身份权限不够，App UID 起 frida-server 又容易崩在 helper dex 路径和 JNI 初始化上。
- 改 debuggable 后慢慢 dump：壳跑得太快，业务 dex 还没加载完进程就没了。

最后跑通的方案是：

> **把 App 改成 debuggable，用 logcat 监听业务 dex 加载完成的瞬间，SIGSTOP 冻住进程，然后以 App UID 直接读 `/proc/<pid>/mem`。**

不是静态解密，也不是 Frida。核心是“抢时间”。

<!--break-->

## 1. 先确认壳的行为

拿到 APK 后，先看 `classes.dex`：

```bash
unzip -l target.apk | grep classes
```

如果 `classes.dex` 很大，但用 `dexdump` 或 `jadx` 看只有少量壳类，基本可以判断业务 dex 被藏起来了。

再看 `classes.dex` 末尾，能看到追加的加密块。这个样本里是 7 个 blob，大小分别是：

```text
0x88b6dc
0x8d0a78
0x71f870
0x9abdf7
0x74a2c0
0x562eac
0x5fc1ec
```

每个 blob 开头高熵，后面熵低一些，说明不是整块简单加密。壳 so 里能看到 `libnesec.so`、`libNetHTProtect.so` 这类文件，基本可以确认是网易易盾一代。

---

## 2. 造一个 debuggable 包

原包不是 debuggable，`run-as` 用不了。所以第一步是重打包：

```bash
apktool d target.apk -o decoded
```

改 `AndroidManifest.xml`：

```xml
<application
    android:debuggable="true"
    ... >
```

然后重新打包：

```bash
apktool b decoded -o unsigned.apk
```

这里有两个坑。

### 2.1 `resources.arsc` 必须未压缩且 4 字节对齐

Android 11+ 对 targetSdk 30+ 的 APK 有要求：`resources.arsc` 必须 stored（不压缩），并且 4 字节对齐。否则安装会报：

```text
Targeting R+ (version 30 and above) requires the resources.arsc of installed APKs
to be stored uncompressed and aligned on a 4-byte boundary
```

可以写个小脚本重写 zip，把 `resources.arsc` 设为 `ZIP_STORED`，并在 extra field 里补 padding，让 data offset 对 4 取模为 0。

### 2.2 签名

用 `apksigner` 签 v2/v3：

```bash
apksigner sign --ks debug.keystore --out debuggable.apk unsigned.apk
```

### 2.3 安装时不要用 incremental

```bash
adb install --no-incremental debuggable.apk
```

如果走 incremental install，`lib/arm64-v8a/wrap.sh` 可能不会被解压出来。这个坑很隐蔽：APK 里明明有 `wrap.sh`，但 `/data/app/.../lib/arm64/` 下就是没有。

> `wrap.sh` 在这个方案里不是必须的，它主要是调试 debuggable 包 native 启动链路用的。真正关键的是 `android:debuggable="true"`，它让 `run-as` 可用。

装好之后确认：

```bash
adb shell run-as $PKG id
```

能输出 App UID 就说明 debuggable 生效了。

---

## 3. 用 logcat 抓“业务 dex 已加载”的瞬间

这是整个方案最关键的一步。

壳检测到 debuggable 后会退出，但它退出之前已经把业务 dex 加载进内存了。问题是启动时间不稳定，直接 `sleep 1` 可能太早，也可能太晚。

所以用 logcat 当信号。App 加载业务 dex 时，`nativeloader` 会打类似这样的日志：

```text
Load .../libmmkv.so using class loader ... (caller=/data/user/0/$PKG/.cache/classes.dex)
```

看到 `classes.dex` 就说明业务 dex 已经加载了。

写一个 watcher，以 App UID 运行：

```sh
#!/system/bin/sh
cd /data/user/0/$PKG || exit 1

logcat -s nativeloader | while read line; do
  case "$line" in
    *classes.dex*)
      pid=$(echo "$line" | awk '{print $3}')
      kill -STOP $pid
      echo "stopped $pid" > files/watch.log
      break
      ;;
  esac
done
```

然后在宿主机上：

```bash
adb shell "run-as $PKG sh files/watchlog.sh > /dev/null 2>&1 &"
adb shell am start -n $PKG/.launch.WelComeActivity
```

这里有两个细节：

1. **PID 要从 logcat 行里解析**，不要用 `pidof $PKG`。App 启动过程中可能出现多个同名进程，`pidof` 拿到的第一个不一定是真正加载业务 dex 的那个。
2. **用 `SIGSTOP`，不要用 `ptrace` attach**。`SIGSTOP` 只是把进程冻住，不会设置 `TracerPid`，对常见的反调试更友好。

进程冻住后，它就不会再执行壳的退出逻辑，业务 dex 也还留在内存里。

---

## 4. 以 App UID 读内存

`run-as` 之后，App UID 可以读自己的：

```text
/proc/<pid>/maps
/proc/<pid>/mem
```

写一个小的 arm64 工具，遍历 maps，把可读内存 dump 出来。核心就是：

```c
int mem = open("/proc/<pid>/mem", O_RDONLY);
pread(mem, buf, size, addr);
```

但这里有个大坑：**业务 dex 不是以 `dex\n` 开头映射的**。

它在匿名 `rw-p` 映射里，映射起点是 dex+4，开头是：

```text
30 33 39 00   -> "039\0"
```

所以如果你按 `dex\n` 魔数扫内存，会直接漏掉。

我的做法是：

1. 在内存里搜业务 dex 里独有的字符串，比如某个业务类名。
2. 找到包含它的匿名映射。
3. 把整个 map dump 出来。
4. 在 map 偏移 `0x1c` 读 `file_size`。
5. 前面补 `dex\n`，再按 `file_size` 截断。

```python
import struct

data = open("map.bin", "rb").read()
size = struct.unpack_from("<I", data, 0x1c)[0]
dex = b"dex\n" + data[:size - 4]
open("classes.dex", "wb").write(dex)
```

为什么是 `0x1c`？因为 map 从 dex+4 开始，dex header 里的 `file_size` 在 dex 偏移 `0x20`，对应 map 偏移就是 `0x1c`。

重建出来的 dex 开头就是：

```text
dex\n039\0
```

这次一共恢复了 6 个业务 dex，主业务 dex 是其中一个，约 10MB。第 7 个 blob 没在本次映射里捕获，但不影响后续 API 分析。

---

## 5. 反编译

拿到 dex 后直接 `jadx`：

```bash
jadx -d out --no-res classes.dex
```

然后就能看到业务类、网络封装、接口常量了。这个样本里 API 路径集中在类似 `nc.a` 的常量类里，网络层在 `m` 类，登录在 `s4.e0`，车辆在 `s4.m`，数字钥匙在 `u7.a`。

---

## 6. 踩过的坑

### 6.1 incremental install 不解压 `wrap.sh`

`adb install` 默认可能走 incremental，`wrap.sh` 不会出现在 `/data/app/.../lib/arm64/`。用 `--no-incremental`。

### 6.2 `resources.arsc` 对齐

targetSdk 30+ 必须 stored + 4 字节对齐，否则安装失败。

### 6.3 壳会主动退出

debuggable 包跑 1 秒多就退出，退出码 28。不要试图 patch 壳的检测逻辑，直接抢在退出前 `SIGSTOP` 更简单。

### 6.4 `pidof` 可能拿错进程

用 logcat 行里的 PID，不要用 `pidof`。

### 6.5 业务 dex 的 map 从 dex+4 开始

按 `dex\n` 扫内存会漏。要么搜业务字符串定位 map，要么按 `039\0` 这种版本号开头去扫。

### 6.6 `.cache/classes.dex` 会被删

壳加载完就删缓存文件，不要指望事后去 pull。要么在它删之前 inotify 抢文件，要么直接读内存。

### 6.7 Frida 不一定好用

shell 身份 attach 不到非 debuggable App；App UID 起 frida-server 又容易在 helper dex 路径、JNI 初始化上崩。这个样本最后没用 Frida。

---

## 7. 这个方案为什么能成

一句话：

> **壳会删 `.cache/classes.dex`，但删不掉已经加载进匿名内存的 dex。**

只要在壳退出前把进程冻住，业务 dex 就还在 `/proc/<pid>/mem` 里。`run-as` 给了我们读自己进程内存的权限，`SIGSTOP` 给了我们时间，logcat 给了我们准确的时机。

这个思路对很多“加载完就退出/删文件”的壳都适用，不限于易盾一代。关键不是逆壳，而是找到“业务 dex 已经加载、壳还没清理”的那个时间窗口。

---

## 8. 小结

完整流程：

```text
1. 改 debuggable，重打包，签 v3，--no-incremental 安装
2. run-as 启动 logcat watcher
3. 看到 nativeloader 的 classes.dex 日志，解析 PID，SIGSTOP
4. 以 App UID 读 /proc/<pid>/maps 和 /proc/<pid>/mem
5. 搜业务字符串定位匿名 map，dump
6. 补 dex\n，按 file_size 截断，重建 dex
7. jadx 反编译
```

没有 patch 壳，没有 Frida，没有静态解密 7 个 blob。就是抢时间。
