# 四维 · MBTI 趣味自测

一个完全免费、极简、零依赖的单文件 MBTI 趣味测试网站。直接用浏览器打开 `index.html` 即可使用，不需要安装、联网、登录或构建。

> 这只是趣味自测，不是官方 MBTI，也不是心理诊断。

![桌面首页](preview-intro-desktop.png)

## 文件

| 文件 | 用途 |
| --- | --- |
| `index.html` | 完整网站：结构、样式、题库、计分、结果全部在这一个文件里 |
| `test-cdp.mjs` | 通过 Chrome DevTools Protocol 驱动无头 Edge / Chrome 的自测脚本 |
| `preview-*.png` | 桌面与手机端的页面截图 |
| `README.md` | 本说明 |

## 功能

- **28 道题**：E/I、S/N、T/F、J/P 各 7 题。每个维度的正向 / 反向表述为 4/3 或 3/4，合计 14 题与 14 题。
- **逐题作答**：一次只显示一题，提供进度条、上一题、下一题；未选择答案时“下一题”保持禁用。
- **即时结果**：显示四个字母、16 型中对应的简短说明、四个维度的两侧百分比。
- **接近平衡提示**：某维度较高的一侧不超过 60% 时，会标出“接近平衡 / 完全持平”并在结果顶部列出说明。
- **重新测试**：一键清空答案、进度和旧结果，回到第 1 题。
- **纯本地计算**：没有后端、数据库、登录、广告、统计或付费；不写入 localStorage / Cookie，也没有任何外部资源请求。
- **原生实现**：原生 HTML + CSS + JavaScript，无框架、无构建工具、无外链字体或脚本。
- **手机与电脑**：响应式布局，320px 宽也不横向溢出；支持键盘操作、屏幕阅读器标签和“减少动态效果”偏好。

结果页的“结果是怎么算的？”中也会向访问者公开计分规则。

## 计分与边界规则

- 5 个选项：很不同意 = −2，不太同意 = −1，不确定 = 0，比较同意 = +1，很同意 = +2。
- 每题按 `pole` 归入一个字母；反向题取负号。每个维度 7 题，得分范围 −14 到 +14。
- 每组第一侧（E / S / T / J）的百分比 = `50% + 得分 ÷ 14 × 50%`，第二侧 = `100% − 第一侧`，四舍五入到整数。两侧相加始终为 100%。
- 较高一侧不超过 60%（即分差 0、1、2 分）时视为“接近平衡”。
- 恰好 50% / 50% 时，为避免结果悬空，暂取该组的后一个字母（I / N / F / P）。这是固定的呈现约定，不代表真实倾向；界面会明确标注“完全持平 · 暂取 X”。

16 型名称与说明是本项目自写的通俗描述，不采用任何官方测评的题本、名称或常模。

## 本地打开

双击 `index.html`，或将它拖进浏览器窗口。也可以直接部署后访问，不需要服务器端代码。

## 自动检查

`test-cdp.mjs` 会用 Node.js 启动本机无头 Edge / Chrome，通过 CDP 驱动真实页面，检查计数、计分、翻页、重测、提示、焦点、响应式溢出、资源请求与运行时错误，并重新生成预览截图。

要求：Node.js 22+（使用内置 `fetch` 与 `WebSocket`），以及本机安装的 Edge 或 Chrome。

```powershell
node test-cdp.mjs
```

最近一次结果：**89 / 89 项通过**。覆盖重点：

- 题库：总数 28、四维各 7、每题 4/3 或 3/4、合计 14/14、文本不重复、五个选项与 16 型资料完整。
- 计分：16 种极端组合逐一得到正确四字母、百分比的 57/43 与 61/39 边界、2 分内提示 / 3 分不提示、全中性时持平与默认字母、非法答案拒绝计分。
- 交互：逐题完成 INTJ 与 ENFJ 两条链路、未作答点击下一题不前进、上一题保留与改选答案、完成 28 题后进入结果页。
- 重测：清空 28 个答案、进度、选中状态和旧结果。
- 提示：三处接近 / 持平提示与徽标、清晰维度不误报。
- 工程：无外部请求、无存储、无未捕获异常、无 console.error；320 / 390 / 768 / 1440px 无横向溢出。

## 免费部署

### 方式一：GitHub Pages（最简）

前置条件：有 GitHub 账号；仓库必须是 **public**（免费账户的 Pages 只对公开仓库开放）。不需要安装 Git，也不需要任何构建命令。

#### A. 网页上传（推荐，不用装 Git）

1. 打开 <https://github.com/new> 新建仓库。Repository name 填 `mbti-test`，选择 **Public**；初始化选项（Add a README file、.gitignore、license）建议全部不勾选，保持空仓库，然后点 **Create repository**。
2. 在仓库首页点 **uploading an existing file** 链接（如果仓库里已有 README，就点右上角 **Add file → Upload files**）。
3. 把本地的 [index.html](index.html) **文件本身**拖进上传框，或者点 **choose your files** 选中它。每次只传一个文件也可以。
   - 文件名必须是小写的 `index.html`，不能是 `Index.html`、`index.HTML` 或加了 `.txt`。
   - 不要上传整个 `mbti-test` 文件夹，也不要把文件放进子文件夹。上传完成后，文件列表中应该**直接看到** `index.html`，而不是 `mbti-test/index.html`。
4. 滚到页面底部 **Commit changes** 区域：
   - Commit message 填 `Add MBTI quiz site`（也可以写中文）；
   - 保持 **Commit directly to the main branch**；
   - 点绿色的 **Commit changes**。
   - 如果这是空仓库的第一次提交，这次提交会自动创建 `main` 分支。
5. 回到仓库的 **Code** 页面，确认文件列表的根目录里直接有 `index.html`。
6. 点仓库顶部菜单的 **Settings → Pages**（在左侧栏）。
7. 在 **Build and deployment** 下：**Source** 选 **Deploy from a branch**；**Branch** 选 `main`；文件夹选 **`/ (root)`**；点 **Save**。
8. 等待 1–3 分钟，刷新 Pages 设置页。顶部出现 **Your site is live at https://<你的用户名>.github.io/<仓库名>/** 后，点 **Visit site** 即可。

如果仓库名是 `<你的用户名>.github.io`，地址就是 `https://<你的用户名>.github.io/`。以后更新网站：重新上传同名 `index.html`、在 `main` 上提交覆盖，Pages 会自动重新发布，通常一两分钟生效。

#### B. 命令行上传（本机已安装 Git 时）

先在 GitHub 创建一个**空的 public 仓库**（不要勾选 Add a README file），然后在本机 PowerShell 中执行：

```powershell
cd "C:\Users\11063\Documents\deepseek-harness\default-workspace\mbti-test"
git init
git add index.html
git commit -m "Add MBTI quiz site"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

然后同样到 **Settings → Pages**，选择 **Deploy from a branch → main → / (root) → Save**。如果 Git 提示没有配置身份，先执行一次 `git config --global user.name "你的名字"` 和 `git config --global user.email "你的邮箱"`；首次 `git push` 时按提示在浏览器里登录 GitHub 即可。

#### 常见问题

- **打开后是 404**：先确认 `index.html` 在仓库根目录、Pages 选的是 `main` 和 `/ (root)`、等待构建完成；再确认仓库是 public、文件名大小写正确。
- **文件列表里是 `mbti-test/index.html`（多了文件夹）**：说明上传时把文件夹也传进去了。删除后重新按上面的方法只上传 `index.html`，或者把 Pages 的文件夹改成对应子目录（更推荐直接放到根目录）。
- **改了文件但网站没变**：确认新文件提交在 `main` 分支、覆盖的是根目录的 `index.html`；等一两分钟强制刷新。

### 方式二：Netlify（最简）

**拖拽部署：**

1. 打开 <https://app.netlify.com/drop>。
2. 把包含 `index.html` 的**文件夹**拖到页面中的上传区域。
3. 完成后会得到一个 `https://xxx.netlify.app` 地址。登录 / 注册后可以保留站点、修改站点名。

不需要构建命令。

**如果通过 Git 连接：** Add new site → Import an existing project → 选择仓库 → Build command 留空，Publish directory 填 `.` → Deploy。

两种平台都会自动提供 HTTPS，免费额度足够托管这个纯静态页面。部署完成后建议直接用手机打开一次，确认翻页、结果和“重新测试”正常。

## 在手机上使用

部署完成后，手机不需要安装任何软件，也不需要把文件传给手机；手机只是通过浏览器访问已经托管好的页面。先按上面的步骤拿到一个 `https://...` 链接，然后：

1. 把链接发到手机（微信“文件传输助手”、QQ、邮件或备忘录都可以），在手机浏览器中打开。
   - Android：推荐 Chrome、Edge 或系统自带浏览器。
   - iPhone：推荐 Safari；如果是在微信里打开，点右上角 `…`，选择“在默认浏览器中打开”。
2. 添加主屏幕图标，之后像打开 App 一样点开：
   - Android Chrome：右上角 `⋮` → **添加到主屏幕** 或 **安装应用**。
   - iPhone Safari：底部 **分享** → **添加到主屏幕** → **添加**。
3. 打开检查：开始测试、上一题 / 下一题、接近平衡提示、重新测试都应正常。手机宽度下页面没有横向滚动条。

> 目前这版是单文件网页，不是离线 PWA。“添加到主屏幕”创建的是联网快捷方式，断网时无法加载；如果要离线使用，请看下一节。

### 离线把文件放进手机（可选）

如果只是想在手机本地打开、不联网：

- **Android**：把 `index.html` 发到手机，保存到“下载”等文件夹，在文件管理器里长按它，选择“用浏览器打开”（不同品牌的叫法略有差异）。如果出现空白、样式丢失或按钮不响应，说明该文件管理器 / 浏览器限制了本地 HTML，改用上面的在线链接。
- **iPhone**：在“文件”App 里点 `index.html` 通常只会进入预览界面，交互不保证完整；建议使用在线链接。确实需要离线时，可借助支持打开本地网页的第三方 App，或请人在电脑上帮你转换成可离线安装的形式。

### 只有手机、没有电脑

也可以用手机浏览器（必要时开启“桌面版网站”）登录 GitHub，新建 public 仓库后通过 **Add file → Upload files** 从手机“文件”里选择 `index.html` 上传并提交；再到 **Settings → Pages** 选择 `main` / `(root)`。步骤与上面的网页上传相同，只是页面控件更小。
