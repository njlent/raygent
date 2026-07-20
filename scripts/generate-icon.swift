#!/usr/bin/env swift

import AppKit
import Foundation

private let canvasSize = NSSize(width: 512, height: 512)
private let badgeRect = NSRect(x: 32, y: 32, width: 448, height: 448)
private let glyphRect = NSRect(x: 46, y: 46, width: 420, height: 420)

private func color(_ hex: UInt32, alpha: CGFloat = 1) -> NSColor {
  NSColor(
    calibratedRed: CGFloat((hex >> 16) & 0xff) / 255,
    green: CGFloat((hex >> 8) & 0xff) / 255,
    blue: CGFloat(hex & 0xff) / 255,
    alpha: alpha
  )
}

private func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data("\(message)\n".utf8))
  exit(1)
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else {
  fail("usage: scripts/generate-icon.swift <prism-svg> <output-png>")
}

let prismURL = URL(fileURLWithPath: arguments[1])
let outputURL = URL(fileURLWithPath: arguments[2])

guard let prismSource = try? String(contentsOf: prismURL, encoding: .utf8) else {
  fail("could not read \(prismURL.path)")
}

let whitePrismSource = prismSource.replacingOccurrences(of: "stroke=\"#000\"", with: "stroke=\"#FFF\"")
guard whitePrismSource != prismSource,
      let prism = NSImage(data: Data(whitePrismSource.utf8))
else {
  fail("could not create a white prism from \(prismURL.path)")
}

guard let bitmap = NSBitmapImageRep(
  bitmapDataPlanes: nil,
  pixelsWide: Int(canvasSize.width),
  pixelsHigh: Int(canvasSize.height),
  bitsPerSample: 8,
  samplesPerPixel: 4,
  hasAlpha: true,
  isPlanar: false,
  colorSpaceName: .deviceRGB,
  bytesPerRow: 0,
  bitsPerPixel: 0
), let context = NSGraphicsContext(bitmapImageRep: bitmap)
else {
  fail("could not create the icon canvas")
}

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context

color(0x000000, alpha: 0).setFill()
NSRect(origin: .zero, size: canvasSize).fill()

let badge = NSBezierPath(roundedRect: badgeRect, xRadius: 112, yRadius: 112)
NSGraphicsContext.saveGraphicsState()
let shadow = NSShadow()
shadow.shadowColor = color(0x070914, alpha: 0.46)
shadow.shadowBlurRadius = 18
shadow.shadowOffset = NSSize(width: 0, height: -8)
shadow.set()
color(0x171B35).setFill()
badge.fill()
NSGraphicsContext.restoreGraphicsState()

NSGraphicsContext.saveGraphicsState()
badge.addClip()
NSGradient(starting: color(0x343D78), ending: color(0x171B35))?.draw(in: badge, angle: 90)
NSGradient(
  colorsAndLocations:
    (color(0xFFFFFF, alpha: 0.11), 0),
    (color(0xFFFFFF, alpha: 0), 0.34)
)?.draw(in: badge, angle: 90)
NSGraphicsContext.restoreGraphicsState()

color(0xFFFFFF, alpha: 0.14).setStroke()
badge.lineWidth = 2
badge.stroke()

prism.draw(
  in: glyphRect,
  from: NSRect(origin: .zero, size: prism.size),
  operation: .sourceOver,
  fraction: 1,
  respectFlipped: true,
  hints: [.interpolation: NSImageInterpolation.high]
)

context.flushGraphics()
NSGraphicsContext.restoreGraphicsState()

let cornerAlpha = bitmap.colorAt(x: 0, y: 0)?.alphaComponent ?? 1
let centerAlpha = bitmap.colorAt(x: 256, y: 256)?.alphaComponent ?? 0
guard bitmap.pixelsWide == 512, bitmap.pixelsHigh == 512, cornerAlpha == 0, centerAlpha == 1 else {
  fail("generated icon failed dimension or alpha validation")
}

guard let png = bitmap.representation(using: .png, properties: [:]) else {
  fail("could not encode the icon as PNG")
}

do {
  try png.write(to: outputURL, options: .atomic)
} catch {
  fail("could not write \(outputURL.path): \(error.localizedDescription)")
}
