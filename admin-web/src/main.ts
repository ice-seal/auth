import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { ElMessageBox, provideGlobalConfig } from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import './styles/index.css'

import App from './App.vue'
import router from './router'
import { vRole } from './directives/role'
import { installElementComponents } from './element-components'

const app = createApp(App)
app.use(createPinia())
app.use(router)
// 只注册用到的组件（src/element-components.ts 由 scripts/gen-element.mjs 生成），不再 app.use(ElementPlus) 整个装进来。
// 全局配置用和整包安装同一个入口设置，ElMessageBox 这类在组件树之外创建的也能读到中文语言包。
// emptyValues：让 '' 成为合法选项值（筛选里的「全部」），清空时统一得到 null
provideGlobalConfig({ locale: zhCn, emptyValues: [null, undefined], valueOnClear: null }, app, true)
installElementComponents(app)
// ElMessageBox 的内容是在组件树之外单独渲染的：不把应用上下文交给它，里面就找不到上面注册的组件。
// 整包安装（app.use(ElementPlus)）会顺手做这件事，改成按需注册之后漏了——封禁确认框里的
// 「永久 / 期限」、到期时间、原因、「解封补时间」因此一直没渲染出来，只能永久封禁。
ElMessageBox._context = app._context
app.directive('role', vRole)
app.mount('#app')
