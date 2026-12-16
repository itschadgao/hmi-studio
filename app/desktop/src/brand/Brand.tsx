import styles from './Brand.module.css'

export function HmiBrandMark({ size = 20 }: { readonly size?: number }) {
  return <span aria-hidden="true" className={styles.mark} style={{ width: size, height: size }} />
}

export function HmiBrandName() {
  return (
    <span className={styles.brandName}>
      <span>画面工坊</span>
      <span className={styles.brandTag}>HMI Studio</span>
    </span>
  )
}
