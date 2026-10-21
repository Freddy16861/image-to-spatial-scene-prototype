import './styles.css'
import { createApp } from './app/createApp.js'

const app = createApp({
  root: document.querySelector('#app')
})

app.start()

window.addEventListener('beforeunload', () => {
  app.dispose()
})
