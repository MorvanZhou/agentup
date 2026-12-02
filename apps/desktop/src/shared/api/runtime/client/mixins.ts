/** 把多个切片类的原型方法拷到目标类（TypeScript 经典 mixin）。 */
export function applyMixins(derivedCtor: Function, constructors: Function[]): void {
  for (const baseCtor of constructors) {
    for (const name of Object.getOwnPropertyNames(baseCtor.prototype)) {
      if (name === "constructor") continue;
      const descriptor = Object.getOwnPropertyDescriptor(baseCtor.prototype, name);
      if (descriptor) Object.defineProperty(derivedCtor.prototype, name, descriptor);
    }
  }
}
